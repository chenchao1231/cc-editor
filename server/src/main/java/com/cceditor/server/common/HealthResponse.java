package com.cceditor.server.common;

public record HealthResponse(
        String status,
        String mode,
        String databaseProduct,
        String databaseVersion,
        String storageDir,
        int projectCount,
        boolean offlineOnly
) {}
