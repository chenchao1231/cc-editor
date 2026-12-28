package com.cceditor.server.common;

import com.cceditor.server.project.ProjectRepository;
import com.cceditor.server.storage.FileStorageService;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.SQLException;

@RestController
@RequestMapping("/api")
public class HealthController {
    private final DataSource dataSource;
    private final ProjectRepository projectRepository;
    private final FileStorageService storageService;
    private final String mode;
    private final boolean offlineOnly;

    public HealthController(
            DataSource dataSource,
            ProjectRepository projectRepository,
            FileStorageService storageService,
            @Value("${cc.mode:h2-standalone}") String mode,
            @Value("${cc.offline-only:true}") boolean offlineOnly
    ) {
        this.dataSource = dataSource;
        this.projectRepository = projectRepository;
        this.storageService = storageService;
        this.mode = mode;
        this.offlineOnly = offlineOnly;
    }

    @GetMapping("/health")
    public HealthResponse health() throws SQLException {
        String dbProduct;
        String dbVersion;
        try (Connection conn = dataSource.getConnection()) {
            DatabaseMetaData meta = conn.getMetaData();
            dbProduct = meta.getDatabaseProductName();
            dbVersion = meta.getDatabaseProductVersion();
        }
        return new HealthResponse(
                "UP",
                mode,
                dbProduct,
                dbVersion,
                storageService.getRootDir().toString(),
                projectRepository.countProjects(),
                offlineOnly
        );
    }
}
