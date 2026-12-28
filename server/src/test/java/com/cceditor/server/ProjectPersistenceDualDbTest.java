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
        JsonNode initial = sampleJson("proj-p0-test", "initial", "0.1.0");

        ProjectDetailDto created = projectService.createProject(
                new CreateProjectRequest("proj-p0-test", "P0 验证工程", "dual-db test", initial)
        );
        assertThat(created.currentRevision()).isEqualTo(1);
        assertThat(created.snapshot().path("name").asString()).isEqualTo("P0 验证工程");

        ProjectDetailDto saved = projectService.saveProject(
                "proj-p0-test",
                new SaveProjectRequest("P0 验证工程 v2", "updated", 1, initial)
        );
        assertThat(saved.currentRevision()).isEqualTo(2);
        assertThat(saved.snapshot().path("name").asString()).isEqualTo("P0 验证工程 v2");
        assertThat(saved.snapshot().path("description").asString()).isEqualTo("updated");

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
        assertThat(reloaded.snapshot().path("name").asString()).isEqualTo("P0 验证工程 v2");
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
    void rejectsInvalidSnapshotFormatsAndMissingFieldsBeforeSaving() {
        // Newer unsupported formatVersion
        assertThatThrownBy(() -> projectService.createProject(
                new CreateProjectRequest("proj-bad-ver", "bad", "", sampleJson("proj-bad-ver", "bad", "0.2.0"))
        ))
                .isInstanceOf(ApiException.class)
                .extracting("status")
                .isEqualTo(HttpStatus.BAD_REQUEST);

        // Missing settings
        ObjectNode missingSettings = (ObjectNode) sampleJson("proj-no-settings", "bad", "0.1.0");
        missingSettings.remove("settings");
        assertThatThrownBy(() -> projectService.createProject(
                new CreateProjectRequest("proj-no-settings", "bad", "", missingSettings)
        ))
                .isInstanceOf(ApiException.class)
                .extracting("status")
                .isEqualTo(HttpStatus.BAD_REQUEST);

        // Missing objects3D[0].transform.position.x
        ObjectNode missingPosX = (ObjectNode) sampleJson("proj-no-x", "bad", "0.1.0");
        ((ObjectNode) missingPosX.get("objects3D").get(0).get("transform").get("position")).remove("x");
        assertThatThrownBy(() -> projectService.createProject(
                new CreateProjectRequest("proj-no-x", "bad", "", missingPosX)
        ))
                .isInstanceOf(ApiException.class)
                .extracting("status")
                .isEqualTo(HttpStatus.BAD_REQUEST);
    }

    @Test
    void rejectsUnicodeAndTraversalProjectIdsToPreventDirectoryCollision() {
        JsonNode snap = sampleJson("tmp", "test", "0.1.0");
        for (String badId : List.of("车站甲", "车站乙", "../escape", "a/b", "with space")) {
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
        projectService.createProject(new CreateProjectRequest(id, "并发测试", "", sampleJson(id, "base", "0.1.0")));

        CyclicBarrier barrier = new CyclicBarrier(2);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<String> fA = pool.submit(() -> attemptSave(id, "alpha", barrier));
            Future<String> fB = pool.submit(() -> attemptSave(id, "bravo", barrier));

            String rA = fA.get(15, TimeUnit.SECONDS);
            String rB = fB.get(15, TimeUnit.SECONDS);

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
            assertThat(reloaded.snapshot().path("name").asString()).isEqualTo(winnerTag);
            assertThat(reloaded.snapshot().path("description").asString()).isEqualTo(winnerTag);

            Path projectDir = tempDir.resolve("storage").resolve("projects").resolve(id);
            try (var stream = Files.list(projectDir)) {
                assertThat(stream.count()).isEqualTo(2);
            }
        } finally {
            pool.shutdownNow();
        }
    }

    private String attemptSave(String id, String tag, CyclicBarrier barrier) throws Exception {
        ObjectNode snap = (ObjectNode) sampleJson(id, "stale-" + tag, "0.1.0");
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

    private JsonNode sampleJson(String id, String tag, String formatVersion) {
        return jsonMapper.readTree("""
                {
                  "id": "%s",
                  "name": "%s",
                  "description": "%s",
                  "manifest": {
                    "formatVersion": "%s",
                    "runtimeApiVersion": "0.1.0",
                    "scriptApiVersion": "0.1.0",
                    "revision": 1,
                    "lockedAssets": { "asset-device-generic": "1.0.0" }
                  },
                  "floors": [
                    {
                      "id": "floor-f1",
                      "name": "F1",
                      "code": "F1",
                      "elevation": 0,
                      "widthMeters": 16,
                      "depthMeters": 10,
                      "origin2D": { "x": 260, "y": 170 },
                      "scalePxPerMeter": 24,
                      "rotationDeg": 0,
                      "color": "#1e293b"
                    },
                    {
                      "id": "floor-f2",
                      "name": "F2",
                      "code": "F2",
                      "elevation": 4.5,
                      "widthMeters": 16,
                      "depthMeters": 10,
                      "origin2D": { "x": 260, "y": 170 },
                      "scalePxPerMeter": 24,
                      "rotationDeg": 0,
                      "color": "#1e3a5f"
                    }
                  ],
                  "objects3D": [
                    {
                      "id": "obj-a", "name": "A", "type": "gate", "businessId": "DEV-A", "floorId": "floor-f1",
                      "parentId": null, "assetId": null, "assetVersion": null, "modelPath": null,
                      "transform": { "position": { "x": 0, "y": 0.6, "z": 0 }, "rotation": { "x": 0, "y": 0, "z": 0 }, "scale": { "x": 1, "y": 1, "z": 1 } },
                      "material": { "color": "#38bdf8", "metalness": 0.3, "roughness": 0.4, "emissive": "#000000", "emissiveIntensity": 0, "opacity": 1 },
                      "properties": {}, "visible": true
                    },
                    {
                      "id": "obj-b", "name": "B", "type": "camera", "businessId": "DEV-B", "floorId": "floor-f2",
                      "parentId": null, "assetId": null, "assetVersion": null, "modelPath": null,
                      "transform": { "position": { "x": 0, "y": 5.1, "z": 0 }, "rotation": { "x": 0, "y": 0, "z": 0 }, "scale": { "x": 1, "y": 1, "z": 1 } },
                      "material": { "color": "#a78bfa", "metalness": 0.3, "roughness": 0.4, "emissive": "#000000", "emissiveIntensity": 0, "opacity": 1 },
                      "properties": {}, "visible": true
                    },
                    {
                      "id": "obj-c", "name": "C", "type": "sensor", "businessId": "DEV-C", "floorId": "floor-f1",
                      "parentId": null, "assetId": null, "assetVersion": null, "modelPath": null,
                      "transform": { "position": { "x": 5, "y": 0.6, "z": 2.5 }, "rotation": { "x": 0, "y": 0, "z": 0 }, "scale": { "x": 1, "y": 1, "z": 1 } },
                      "material": { "color": "#34d399", "metalness": 0.3, "roughness": 0.4, "emissive": "#000000", "emissiveIntensity": 0, "opacity": 1 },
                      "properties": {}, "visible": true
                    }
                  ],
                  "nodes2D": [
                    {
                      "id": "node-a", "name": "A", "type": "gate", "businessId": "DEV-A", "floorId": "floor-f1", "linkedObjectId": "obj-a",
                      "transform": { "x": 260, "y": 170, "rotation": 0, "width": 44, "height": 44 }, "iconColor": "#38bdf8", "label": "A", "visible": true
                    }
                  ],
                  "effects": [
                    {
                      "id": "effect-alarm-ripple", "name": "ripple", "type": "custom-glsl", "enabled": true,
                      "vertexShader": "void main(){}", "fragmentShader": "void main(){}", "params": []
                    }
                  ],
                  "scripts": [
                    { "id": "script-editor", "name": "e", "kind": "editor", "code": "// editor batch", "enabled": true },
                    { "id": "script-runtime", "name": "r", "kind": "runtime", "code": "export default {}", "enabled": true }
                  ],
                  "linkageRules": [],
                  "settings": {
                    "activeFloorId": "floor-f1",
                    "syncPositionEnabled": false,
                    "positionSyncEpsilon": 0.01,
                    "defaultCamera": { "position": [13, 12, 15], "target": [0, 2.2, 0] }
                  }
                }
                """.formatted(id, tag, tag, formatVersion));
    }
}
