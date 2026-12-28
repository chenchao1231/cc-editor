package com.cceditor.server;

import com.cceditor.server.boot.CcEditorServerApplication;
import com.cceditor.server.common.ApiException;
import com.cceditor.server.project.ProjectModels.CreateProjectRequest;
import com.cceditor.server.project.ProjectModels.ProjectDetailDto;
import com.cceditor.server.project.ProjectModels.SaveProjectRequest;
import com.cceditor.server.project.ProjectPackageService;
import com.cceditor.server.project.ProjectService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpStatus;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

import java.io.ByteArrayInputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.*;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@SpringBootTest(classes = CcEditorServerApplication.class)
class ProjectPersistenceDualDbTest {

    @TempDir
    static Path tempDir;

    @DynamicPropertySource
    static void configureTempH2(DynamicPropertyRegistry registry) {
        Path dbFile = tempDir.resolve("h2").resolve("cc-editor-test");
        Path storageDir = tempDir.resolve("storage");
        registry.add("spring.profiles.active", () -> "h2");
        registry.add("spring.datasource.url", () ->
                "jdbc:h2:file:" + dbFile.toAbsolutePath() + ";DB_CLOSE_DELAY=-1");
        registry.add("cc.storage.root", () -> storageDir.toAbsolutePath().toString());
    }

    @Autowired
    ProjectService projectService;

    @Autowired
    ProjectPackageService packageService;

    @Autowired
    JsonMapper jsonMapper;

    @Test
    void persistsRevisionsRejectsStaleWritesAndExportsCcProjectZip() throws Exception {
        JsonNode initial = sampleJson("proj-p0-test", "initial");

        ProjectDetailDto created = projectService.createProject(
                new CreateProjectRequest("proj-p0-test", "P0 验证工程", "dual-db test", initial)
        );
        assertThat(created.currentRevision()).isEqualTo(1);

        ProjectDetailDto saved = projectService.saveProject(
                "proj-p0-test",
                new SaveProjectRequest("P0 验证工程 v2", "updated", 1, initial)
        );
        assertThat(saved.currentRevision()).isEqualTo(2);

        assertThatThrownBy(() -> projectService.saveProject(
                "proj-p0-test",
                new SaveProjectRequest("stale overwrite", "bad", 1, initial)
        ))
                .isInstanceOf(ApiException.class)
                .extracting("status")
                .isEqualTo(HttpStatus.CONFLICT);

        ProjectDetailDto reloaded = projectService.getProject("proj-p0-test");
        assertThat(reloaded.currentRevision()).isEqualTo(2);
        assertThat(reloaded.snapshot().path("objects3D")).hasSize(3);
        assertThat(projectService.listVersions("proj-p0-test")).hasSize(2);

        byte[] zipBytes = packageService.exportCcProjectZip("proj-p0-test");
        Set<String> entries = new HashSet<>();
        try (ZipInputStream zis = new ZipInputStream(new ByteArrayInputStream(zipBytes))) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                entries.add(entry.getName());
            }
        }
        assertThat(entries).contains(
                "manifest.json",
                "project.json",
                "scenes/default.json",
                "displays/default.json",
                "effects/default.json",
                "events/linkages.json",
                "scripts/editor/script-editor.js",
                "scripts/runtime/script-runtime.js",
                "shaders/effect-alarm-ripple.frag.glsl"
        );
    }

    @Test
    void rejectsUnicodeAndTraversalProjectIdsToPreventDirectoryCollision() {
        JsonNode snap = sampleJson("tmp", "test");
        for (String badId : List.of("车站甲", "车站乙", "../escape", "a/b", "with space", "")) {
            if (badId.isEmpty()) continue;
            assertThatThrownBy(() -> projectService.createProject(
                    new CreateProjectRequest(badId, badId, "", snap)
            ))
                    .isInstanceOf(ApiException.class)
                    .extracting("status")
                    .isEqualTo(HttpStatus.BAD_REQUEST);
        }
    }

    @Test
    void concurrentSaveNeverOverwritesWinningSnapshotAndCleansLoserFile() throws Exception {
        String id = "proj-concurrent-h2";
        projectService.createProject(new CreateProjectRequest(id, "并发测试", "", sampleJson(id, "base")));

        CyclicBarrier barrier = new CyclicBarrier(2);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<String> fA = pool.submit(() -> attemptSave(id, "alpha", barrier));
            Future<String> fB = pool.submit(() -> attemptSave(id, "bravo", barrier));

            String rA = fA.get(15, TimeUnit.SECONDS);
            String rB = fB.get(15, TimeUnit.SECONDS);

            // Exactly one winner and one 409 conflict loser
            List<String> outcomes = List.of(rA, rB);
            assertThat(outcomes.stream().filter(s -> s.startsWith("OK:")).count()).isEqualTo(1);
            assertThat(outcomes.stream().filter(s -> s.equals("CONFLICT")).count()).isEqualTo(1);

            String winnerTag = outcomes.stream()
                    .filter(s -> s.startsWith("OK:"))
                    .findFirst()
                    .orElseThrow()
                    .substring(3);

            ProjectDetailDto reloaded = projectService.getProject(id);
            assertThat(reloaded.currentRevision()).isEqualTo(2);
            assertThat(reloaded.name()).isEqualTo(winnerTag);
            assertThat(reloaded.snapshot().path("description").asString()).isEqualTo(winnerTag);

            // Ensure ONLY rev-1 and rev-2 files exist (loser file was cleaned up!)
            Path projectDir = tempDir.resolve("storage").resolve("projects").resolve(id);
            try (var stream = Files.list(projectDir)) {
                assertThat(stream.count()).isEqualTo(2);
            }
        } finally {
            pool.shutdownNow();
        }
    }

    private String attemptSave(String id, String tag, CyclicBarrier barrier) throws Exception {
        ObjectNode snap = (ObjectNode) sampleJson(id, tag);
        barrier.await(10, TimeUnit.SECONDS);
        try {
            projectService.saveProject(id, new SaveProjectRequest(tag, tag, 1, snap));
            return "OK:" + tag;
        } catch (ApiException e) {
            if (e.getStatus() == HttpStatus.CONFLICT) {
                return "CONFLICT";
            }
            throw e;
        }
    }

    private JsonNode sampleJson(String id, String tag) {
        return jsonMapper.readTree("""
                {
                  "id": "%s",
                  "name": "%s",
                  "description": "%s",
                  "manifest": {
                    "formatVersion": "0.1.0",
                    "runtimeApiVersion": "0.1.0",
                    "scriptApiVersion": "0.1.0",
                    "revision": 1,
                    "lockedAssets": { "asset-device-generic": "1.0.0" }
                  },
                  "objects3D": [
                    { "id": "obj-a", "businessId": "DEV-A", "floorId": "floor-f1" },
                    { "id": "obj-b", "businessId": "DEV-B", "floorId": "floor-f2" },
                    { "id": "obj-c", "businessId": "DEV-C", "floorId": "floor-f1" }
                  ],
                  "nodes2D": [
                    { "id": "node-a", "businessId": "DEV-A", "linkedObjectId": "obj-a" }
                  ],
                  "effects": [
                    {
                      "id": "effect-alarm-ripple",
                      "vertexShader": "void main(){}",
                      "fragmentShader": "void main(){}"
                    }
                  ],
                  "scripts": [
                    { "id": "script-editor", "kind": "editor", "code": "// editor batch" },
                    { "id": "script-runtime", "kind": "runtime", "code": "export default {}" }
                  ],
                  "linkageRules": []
                }
                """.formatted(id, tag, tag));
    }
}
