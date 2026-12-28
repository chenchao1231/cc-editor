package com.cceditor.server;

import com.cceditor.server.boot.CcEditorServerApplication;
import com.cceditor.server.common.ApiException;
import com.cceditor.server.project.ProjectModels.CreateProjectRequest;
import com.cceditor.server.project.ProjectModels.ProjectDetailDto;
import com.cceditor.server.project.ProjectModels.SaveProjectRequest;
import com.cceditor.server.project.ProjectService;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpStatus;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Runs against a real PostgreSQL instance inside a UNIQUE isolated schema per run
 * (safe for shared databases and parallel CI runs) and drops ONLY that schema afterward.
 * Enable via env vars: PG_TEST_URL, PG_TEST_USER, PG_TEST_PASS.
 */
@EnabledIfEnvironmentVariable(named = "PG_TEST_URL", matches = ".+")
@ActiveProfiles("pg")
@SpringBootTest(classes = CcEditorServerApplication.class)
class ProjectPersistencePostgresTest {

    private static final String TEST_SCHEMA =
            "cc_editor_p0_test_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);

    @TempDir
    static Path tempDir;

    @DynamicPropertySource
    static void configurePostgres(DynamicPropertyRegistry registry) {
        String url = System.getenv("PG_TEST_URL");
        String user = System.getenv("PG_TEST_USER");
        String pass = System.getenv("PG_TEST_PASS");

        try (Connection c = DriverManager.getConnection(url, user, pass);
             Statement st = c.createStatement()) {
            st.execute("CREATE SCHEMA " + TEST_SCHEMA);
        } catch (Exception e) {
            throw new IllegalStateException("Failed to create isolated schema " + TEST_SCHEMA, e);
        }

        String jdbcUrlWithSchema = url.contains("?")
                ? url + "&currentSchema=" + TEST_SCHEMA
                : url + "?currentSchema=" + TEST_SCHEMA;

        registry.add("spring.datasource.url", () -> jdbcUrlWithSchema);
        registry.add("spring.datasource.driver-class-name", () -> "org.postgresql.Driver");
        registry.add("spring.datasource.username", () -> user);
        registry.add("spring.datasource.password", () -> pass);
        registry.add("spring.flyway.schemas", () -> TEST_SCHEMA);
        registry.add("cc.storage.root", () -> tempDir.resolve("pg-storage").toAbsolutePath().toString());
    }

    @AfterAll
    static void dropIsolatedSchema() {
        String url = System.getenv("PG_TEST_URL");
        String user = System.getenv("PG_TEST_USER");
        String pass = System.getenv("PG_TEST_PASS");
        if (url == null || url.isBlank()) return;
        try (Connection c = DriverManager.getConnection(url, user, pass);
             Statement st = c.createStatement()) {
            st.execute("DROP SCHEMA IF EXISTS " + TEST_SCHEMA + " CASCADE");
        } catch (Exception ignored) {
            // Best-effort cleanup
        }
    }

    @Autowired
    ProjectService projectService;

    @Autowired
    JsonMapper jsonMapper;

    @Test
    void concurrentSaveIsConsistentAndOrphanSnapshotIsCleanedOnPostgreSQL() throws Exception {
        String id = "proj-concurrent-pg";
        projectService.createProject(new CreateProjectRequest(id, "PG 并发测试", "base", validSnapshot(id, "base", "0.1.0")));

        CyclicBarrier barrier = new CyclicBarrier(2);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<String> fA = pool.submit(() -> attemptSave(id, "alpha", barrier));
            Future<String> fB = pool.submit(() -> attemptSave(id, "bravo", barrier));

            String rA = fA.get(20, TimeUnit.SECONDS);
            String rB = fB.get(20, TimeUnit.SECONDS);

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

            Path projectDir = tempDir.resolve("pg-storage").resolve("projects").resolve(id);
            try (var stream = Files.list(projectDir)) {
                assertThat(stream.count()).isEqualTo(2);
            }
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void normalizesMetadataAndRejectsInvalidSnapshotsOnPostgreSQL() {
        String id = "proj-meta-pg";
        // Create with mismatched snapshot name — server MUST normalize snapshot.name == req.name
        ProjectDetailDto created = projectService.createProject(
                new CreateProjectRequest(id, "canonical-name-1", "desc-1", validSnapshot(id, "stale-name", "0.1.0"))
        );
        assertThat(created.name()).isEqualTo("canonical-name-1");
        assertThat(created.snapshot().path("name").asString()).isEqualTo("canonical-name-1");

        // Save with new name — BOTH DB column and JSON snapshot MUST match
        ProjectDetailDto saved = projectService.saveProject(
                id,
                new SaveProjectRequest("revision-name-2", "desc-2", 1, validSnapshot(id, "old-snap-name", "0.1.0"))
        );
        assertThat(saved.name()).isEqualTo("revision-name-2");
        assertThat(saved.snapshot().path("name").asString()).isEqualTo("revision-name-2");

        // Reject unsupported newer formatVersion 0.2.0
        assertThatThrownBy(() -> projectService.saveProject(
                id,
                new SaveProjectRequest("bad", "bad", 2, validSnapshot(id, "bad", "0.2.0"))
        ))
                .isInstanceOf(ApiException.class)
                .extracting("status")
                .isEqualTo(HttpStatus.BAD_REQUEST);

        // Reject missing settings
        ObjectNode noSettings = (ObjectNode) validSnapshot(id, "no-settings", "0.1.0");
        noSettings.remove("settings");
        assertThatThrownBy(() -> projectService.saveProject(
                id,
                new SaveProjectRequest("bad", "bad", 2, noSettings)
        ))
                .isInstanceOf(ApiException.class)
                .extracting("status")
                .isEqualTo(HttpStatus.BAD_REQUEST);
    }

    private String attemptSave(String id, String tag, CyclicBarrier barrier) throws Exception {
        ObjectNode snap = (ObjectNode) validSnapshot(id, "old-" + tag, "0.1.0");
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

    private JsonNode validSnapshot(String id, String name, String formatVersion) {
        return jsonMapper.readTree("""
                {
                  "id": "%s",
                  "name": "%s",
                  "description": "desc",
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
                    }
                  ],
                  "objects3D": [
                    {
                      "id": "obj-a",
                      "name": "A",
                      "type": "gate",
                      "businessId": "DEV-A",
                      "floorId": "floor-f1",
                      "parentId": null,
                      "assetId": null,
                      "assetVersion": null,
                      "modelPath": null,
                      "transform": {
                        "position": { "x": 0, "y": 0.6, "z": 0 },
                        "rotation": { "x": 0, "y": 0, "z": 0 },
                        "scale": { "x": 1, "y": 1, "z": 1 }
                      },
                      "material": { "color": "#38bdf8", "metalness": 0.3, "roughness": 0.4, "emissive": "#000000", "emissiveIntensity": 0, "opacity": 1 },
                      "properties": {},
                      "visible": true
                    }
                  ],
                  "nodes2D": [
                    {
                      "id": "node-a",
                      "name": "A",
                      "type": "gate",
                      "businessId": "DEV-A",
                      "floorId": "floor-f1",
                      "linkedObjectId": "obj-a",
                      "transform": { "x": 260, "y": 170, "rotation": 0, "width": 44, "height": 44 },
                      "iconColor": "#38bdf8",
                      "label": "A",
                      "visible": true
                    }
                  ],
                  "effects": [],
                  "scripts": [],
                  "linkageRules": [],
                  "settings": {
                    "activeFloorId": "floor-f1",
                    "syncPositionEnabled": false,
                    "positionSyncEpsilon": 0.01,
                    "defaultCamera": { "position": [13, 12, 15], "target": [0, 2.2, 0] }
                  }
                }
                """.formatted(id, name, formatVersion));
    }
}
