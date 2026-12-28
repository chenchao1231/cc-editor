package com.cceditor.server.project;

import com.cceditor.server.project.ProjectModels.ProjectRow;
import com.cceditor.server.project.ProjectModels.ProjectVersionDto;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;

@Repository
public class ProjectRepository {
    private final JdbcClient jdbcClient;

    public ProjectRepository(JdbcClient jdbcClient) {
        this.jdbcClient = jdbcClient;
    }

    public int countProjects() {
        Integer count = jdbcClient.sql("SELECT COUNT(*) FROM project")
                .query(Integer.class)
                .single();
        return count == null ? 0 : count;
    }

    public List<ProjectRow> findAll() {
        return jdbcClient.sql("""
                        SELECT id, name, description, current_revision, format_version, snapshot_path, created_at, updated_at
                        FROM project
                        ORDER BY updated_at DESC
                        """)
                .query(this::mapProjectRow)
                .list();
    }

    public Optional<ProjectRow> findById(String id) {
        return jdbcClient.sql("""
                        SELECT id, name, description, current_revision, format_version, snapshot_path, created_at, updated_at
                        FROM project
                        WHERE id = :id
                        """)
                .param("id", id)
                .query(this::mapProjectRow)
                .optional();
    }

    public void insertProject(
            String id,
            String name,
            String description,
            int revision,
            String formatVersion,
            String snapshotPath,
            Instant now
    ) {
        Timestamp ts = Timestamp.from(now);
        jdbcClient.sql("""
                        INSERT INTO project (id, name, description, current_revision, format_version, snapshot_path, created_at, updated_at)
                        VALUES (:id, :name, :description, :revision, :formatVersion, :snapshotPath, :createdAt, :updatedAt)
                        """)
                .param("id", id)
                .param("name", name)
                .param("description", description == null ? "" : description)
                .param("revision", revision)
                .param("formatVersion", formatVersion)
                .param("snapshotPath", snapshotPath)
                .param("createdAt", ts)
                .param("updatedAt", ts)
                .update();
    }

    /**
     * Optimistic-locking update: returns 1 if expectedRevision matched, 0 if conflict occurred.
     */
    public int updateProjectRevision(
            String id,
            String name,
            String description,
            int expectedRevision,
            int newRevision,
            String formatVersion,
            String snapshotPath,
            Instant now
    ) {
        return jdbcClient.sql("""
                        UPDATE project
                        SET name = :name,
                            description = :description,
                            current_revision = :newRevision,
                            format_version = :formatVersion,
                            snapshot_path = :snapshotPath,
                            updated_at = :updatedAt
                        WHERE id = :id AND current_revision = :expectedRevision
                        """)
                .param("id", id)
                .param("name", name)
                .param("description", description == null ? "" : description)
                .param("expectedRevision", expectedRevision)
                .param("newRevision", newRevision)
                .param("formatVersion", formatVersion)
                .param("snapshotPath", snapshotPath)
                .param("updatedAt", Timestamp.from(now))
                .update();
    }

    public void insertVersion(
            String projectId,
            int revision,
            String formatVersion,
            String snapshotPath,
            String sha256,
            String savedBy,
            Instant savedAt
    ) {
        jdbcClient.sql("""
                        INSERT INTO project_version (project_id, revision, format_version, snapshot_path, sha256, saved_by, saved_at)
                        VALUES (:projectId, :revision, :formatVersion, :snapshotPath, :sha256, :savedBy, :savedAt)
                        """)
                .param("projectId", projectId)
                .param("revision", revision)
                .param("formatVersion", formatVersion)
                .param("snapshotPath", snapshotPath)
                .param("sha256", sha256)
                .param("savedBy", savedBy)
                .param("savedAt", Timestamp.from(savedAt))
                .update();
    }

    public List<ProjectVersionDto> findVersions(String projectId) {
        return jdbcClient.sql("""
                        SELECT revision, format_version, sha256, saved_by, saved_at
                        FROM project_version
                        WHERE project_id = :projectId
                        ORDER BY revision DESC
                        """)
                .param("projectId", projectId)
                .query((rs, rowNum) -> new ProjectVersionDto(
                        rs.getInt("revision"),
                        rs.getString("format_version"),
                        rs.getString("sha256"),
                        rs.getString("saved_by"),
                        rs.getTimestamp("saved_at").toInstant()
                ))
                .list();
    }

    public void replaceAssetRefs(String projectId, int revision, java.util.Map<String, String> lockedAssets) {
        jdbcClient.sql("DELETE FROM project_asset_ref WHERE project_id = :pid AND revision = :rev")
                .param("pid", projectId)
                .param("rev", revision)
                .update();

        for (var entry : lockedAssets.entrySet()) {
            jdbcClient.sql("""
                            INSERT INTO project_asset_ref (project_id, revision, asset_id, asset_version)
                            VALUES (:pid, :rev, :aid, :ver)
                            """)
                    .param("pid", projectId)
                    .param("rev", revision)
                    .param("aid", entry.getKey())
                    .param("ver", entry.getValue())
                    .update();
        }
    }

    private ProjectRow mapProjectRow(java.sql.ResultSet rs, int rowNum) throws java.sql.SQLException {
        return new ProjectRow(
                rs.getString("id"),
                rs.getString("name"),
                rs.getString("description"),
                rs.getInt("current_revision"),
                rs.getString("format_version"),
                rs.getString("snapshot_path"),
                rs.getTimestamp("created_at").toInstant(),
                rs.getTimestamp("updated_at").toInstant()
        );
    }
}
