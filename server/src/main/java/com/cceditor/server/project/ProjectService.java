package com.cceditor.server.project;

import com.cceditor.server.common.ApiException;
import com.cceditor.server.project.ProjectModels.*;
import com.cceditor.server.storage.FileStorageService;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@Service
public class ProjectService {
    private final ProjectRepository repository;
    private final FileStorageService storage;
    private final ProjectSnapshotValidator validator;
    private final JsonMapper jsonMapper;

    public ProjectService(
            ProjectRepository repository,
            FileStorageService storage,
            ProjectSnapshotValidator validator,
            JsonMapper jsonMapper
    ) {
        this.repository = repository;
        this.storage = storage;
        this.validator = validator;
        this.jsonMapper = jsonMapper;
    }

    public List<ProjectSummaryDto> listProjects() {
        return repository.findAll().stream()
                .map(r -> new ProjectSummaryDto(
                        r.id(), r.name(), r.description(), r.currentRevision(), r.formatVersion(), r.updatedAt()
                ))
                .toList();
    }

    public ProjectDetailDto getProject(String id) {
        storage.validateProjectId(id);
        ProjectRow row = repository.findById(id)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Project not found: " + id));
        String json = storage.readText(row.snapshotPath());
        JsonNode snapshot = jsonMapper.readTree(json);
        return new ProjectDetailDto(
                row.id(), row.name(), row.description(), row.currentRevision(), row.formatVersion(), row.updatedAt(), snapshot
        );
    }

    public List<ProjectVersionDto> listVersions(String id) {
        storage.validateProjectId(id);
        if (repository.findById(id).isEmpty()) {
            throw new ApiException(HttpStatus.NOT_FOUND, "Project not found: " + id);
        }
        return repository.findVersions(id);
    }

    @Transactional
    public ProjectDetailDto createProject(CreateProjectRequest req) {
        String id = (req.id() == null || req.id().isBlank())
                ? "proj-" + UUID.randomUUID().toString().replace("-", "").substring(0, 12)
                : req.id();
        storage.validateProjectId(id);

        if (req.snapshot() == null || !req.snapshot().isObject()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "Project snapshot JSON object is required");
        }
        if (repository.findById(id).isPresent()) {
            throw new ApiException(HttpStatus.CONFLICT, "Project already exists: " + id);
        }

        Instant now = Instant.now();
        int initialRevision = 1;
        ObjectNode normalized = (ObjectNode) req.snapshot().deepCopy();
        String name = (req.name() == null || req.name().isBlank())
                ? normalized.path("name").asString(id)
                : req.name();
        String desc = req.description() == null ? normalized.path("description").asString("") : req.description();

        // Normalize metadata so DB columns and JSON snapshot are ALWAYS 100% consistent
        normalized.put("id", id);
        normalized.put("name", name);
        normalized.put("description", desc);
        String formatVersion = updateManifestMetadata(normalized, initialRevision, now);

        // Validate full snapshot BEFORE writing to disk or DB
        validator.validate(normalized);

        String json = jsonMapper.writeValueAsString(normalized);
        FileStorageService.StoredFile stored = storage.writeProjectSnapshot(id, initialRevision, json);
        cleanupFileOnRollback(stored.relativePath());

        try {
            repository.insertProject(id, name, desc, initialRevision, formatVersion, stored.relativePath(), now);
            repository.insertVersion(id, initialRevision, formatVersion, stored.relativePath(), stored.sha256(), "p0-user", now);
            repository.replaceAssetRefs(id, initialRevision, extractLockedAssets(normalized));
        } catch (DuplicateKeyException e) {
            storage.deleteQuietly(stored.relativePath());
            throw new ApiException(HttpStatus.CONFLICT, "Project already exists: " + id);
        }

        return new ProjectDetailDto(id, name, desc, initialRevision, formatVersion, now, normalized);
    }

    @Transactional
    public ProjectDetailDto saveProject(String id, SaveProjectRequest req) {
        storage.validateProjectId(id);
        ProjectRow existing = repository.findById(id)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "Project not found: " + id));
        if (req.snapshot() == null || !req.snapshot().isObject()) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "Project snapshot JSON object is required");
        }
        if (existing.currentRevision() != req.expectedRevision()) {
            throw new ApiException(
                    HttpStatus.CONFLICT,
                    "Revision conflict: expected=" + req.expectedRevision() + ", current=" + existing.currentRevision()
            );
        }

        Instant now = Instant.now();
        int nextRevision = existing.currentRevision() + 1;
        ObjectNode normalized = (ObjectNode) req.snapshot().deepCopy();
        String name = (req.name() == null || req.name().isBlank()) ? existing.name() : req.name();
        String desc = req.description() == null ? existing.description() : req.description();

        // Normalize metadata so DB columns and JSON snapshot are ALWAYS 100% consistent
        normalized.put("id", id);
        normalized.put("name", name);
        normalized.put("description", desc);
        String formatVersion = updateManifestMetadata(normalized, nextRevision, now);

        // Validate full snapshot BEFORE writing to disk or DB
        validator.validate(normalized);

        String json = jsonMapper.writeValueAsString(normalized);

        // Write to an immutable unique path; concurrent losers NEVER touch the winner's file.
        FileStorageService.StoredFile stored = storage.writeProjectSnapshot(id, nextRevision, json);
        cleanupFileOnRollback(stored.relativePath());

        int updated = repository.updateProjectRevision(
                id, name, desc, req.expectedRevision(), nextRevision, formatVersion, stored.relativePath(), now
        );
        if (updated == 0) {
            storage.deleteQuietly(stored.relativePath());
            throw new ApiException(HttpStatus.CONFLICT, "Concurrent revision conflict on project: " + id);
        }

        try {
            repository.insertVersion(id, nextRevision, formatVersion, stored.relativePath(), stored.sha256(), "p0-user", now);
        } catch (DuplicateKeyException e) {
            storage.deleteQuietly(stored.relativePath());
            throw new ApiException(HttpStatus.CONFLICT, "Concurrent revision conflict on project: " + id);
        }
        repository.replaceAssetRefs(id, nextRevision, extractLockedAssets(normalized));

        return new ProjectDetailDto(id, name, desc, nextRevision, formatVersion, now, normalized);
    }

    private void cleanupFileOnRollback(String relativePath) {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCompletion(int status) {
                    if (status != STATUS_COMMITTED) {
                        storage.deleteQuietly(relativePath);
                    }
                }
            });
        }
    }

    private String updateManifestMetadata(ObjectNode snapshot, int revision, Instant now) {
        String formatVersion = "0.1.0";
        if (snapshot.has("manifest") && snapshot.get("manifest").isObject()) {
            ObjectNode manifest = (ObjectNode) snapshot.get("manifest");
            manifest.put("revision", revision);
            manifest.put("updatedAt", now.toString());
            if (manifest.has("formatVersion") && manifest.get("formatVersion").isString()) {
                formatVersion = manifest.get("formatVersion").asString();
            }
        }
        return formatVersion;
    }

    private Map<String, String> extractLockedAssets(ObjectNode snapshot) {
        Map<String, String> result = new LinkedHashMap<>();
        JsonNode locked = snapshot.path("manifest").path("lockedAssets");
        if (locked.isObject()) {
            locked.properties().forEach(entry -> result.put(entry.getKey(), entry.getValue().asString()));
        }
        return result;
    }
}
