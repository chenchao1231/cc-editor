package com.cceditor.server.project;

import tools.jackson.databind.JsonNode;

import java.time.Instant;

public final class ProjectModels {
    private ProjectModels() {}

    public record ProjectSummaryDto(
            String id,
            String name,
            String description,
            int currentRevision,
            String formatVersion,
            Instant updatedAt
    ) {}

    public record ProjectDetailDto(
            String id,
            String name,
            String description,
            int currentRevision,
            String formatVersion,
            Instant updatedAt,
            JsonNode snapshot
    ) {}

    public record ProjectVersionDto(
            int revision,
            String formatVersion,
            String sha256,
            String savedBy,
            Instant savedAt
    ) {}

    public record CreateProjectRequest(
            String id,
            String name,
            String description,
            JsonNode snapshot
    ) {}

    public record SaveProjectRequest(
            String name,
            String description,
            int expectedRevision,
            JsonNode snapshot
    ) {}

    public record ProjectRow(
            String id,
            String name,
            String description,
            int currentRevision,
            String formatVersion,
            String snapshotPath,
            Instant createdAt,
            Instant updatedAt
    ) {}
}
