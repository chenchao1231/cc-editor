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
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Runs against a real PostgreSQL instance inside an isolated schema (cc_editor_p0_test)
 * and drops ONLY that schema afterward so shared databases remain completely untouched.
 * Enable via env vars: PG_TEST_URL, PG_TEST_USER, PG_TEST_PASS.
 */
@EnabledIfEnvironmentVariable(named = "PG_TEST_URL", matches = ".+")
@ActiveProfiles("pg")
@SpringBootTest(classes = CcEditorServerApplication.class)
class ProjectPersistencePostgresTest {

    private static final String TEST_SCHEMA = "cc_editor_p0_test";

    @TempDir
    static Path tempDir;

    @DynamicPropertySource
    static void configurePostgres(DynamicPropertyRegistry registry) {
        String url = System.getenv("PG_TEST_URL");
        String user = System.getenv("PG_TEST_USER");
        String pass = System.getenv("PG_TEST_PASS");

        // Ensure isolated schema exists before Spring Boot Flyway runs
        try (Connection c = DriverManager.getConnection(url, user, pass);
             Statement st = c.createStatement()) {
            st.execute("DROP SCHEMA IF EXISTS " + TEST_SCHEMA + " CASCADE");
            st.execute("CREATE SCHEMA " + TEST_SCHEMA);
        } catch (Exception e) {
            throw new IllegalStateException("Failed to prepare isolated schema " + TEST_SCHEMA, e);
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
        projectService.createProject(new CreateProjectRequest(id, "PG 并发测试", "base", sampleJson(id, "base")));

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
            assertThat(reloaded.snapshot().path("description").asString()).isEqualTo(winnerTag);

            Path projectDir = tempDir.resolve("pg-storage").resolve("projects").resolve(id);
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
                    "revision": 1,
                    "lockedAssets": { "asset-device-generic": "1.0.0" }
                  },
                  "objects3D": []
                }
                """.formatted(id, tag, tag));
    }
}
