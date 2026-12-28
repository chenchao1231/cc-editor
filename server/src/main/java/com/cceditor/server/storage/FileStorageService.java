package com.cceditor.server.storage;

import com.cceditor.server.common.ApiException;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.UUID;
import java.util.regex.Pattern;

@Service
public class FileStorageService {
    /**
     * Strict whitelist for storage-safe project IDs.
     * Prevents directory traversal AND eliminates lossy character collapsing (e.g. two Unicode names mapping to "___").
     */
    public static final Pattern VALID_PROJECT_ID = Pattern.compile("^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$");

    private final Path rootDir;

    public FileStorageService(@Value("${cc.storage.root:./storage}") String rootPath) {
        this.rootDir = Path.of(rootPath).toAbsolutePath().normalize();
        try {
            Files.createDirectories(this.rootDir.resolve("projects"));
        } catch (IOException e) {
            throw new IllegalStateException("Cannot initialize storage directory: " + this.rootDir, e);
        }
    }

    public Path getRootDir() {
        return rootDir;
    }

    public record StoredFile(String relativePath, String sha256) {}

    public void validateProjectId(String projectId) {
        if (projectId == null || projectId.isBlank() || !VALID_PROJECT_ID.matcher(projectId).matches()) {
            throw new ApiException(
                    HttpStatus.BAD_REQUEST,
                    "Invalid project id '" + projectId + "': must match ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$"
            );
        }
    }

    /**
     * Writes an IMMUTABLE unique snapshot file per save attempt.
     * Two concurrent requests targeting the same revision write to completely distinct files,
     * so a losing optimistic-lock request can NEVER overwrite the winning snapshot.
     */
    public StoredFile writeProjectSnapshot(String projectId, int revision, String json) {
        validateProjectId(projectId);
        Path dir = rootDir.resolve("projects").resolve(projectId).normalize();
        if (!dir.startsWith(rootDir.resolve("projects"))) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "Invalid project storage path: " + projectId);
        }

        String token = UUID.randomUUID().toString().replace("-", "");
        Path target = dir.resolve("rev-" + revision + "-" + token + ".json");
        Path temp = dir.resolve("rev-" + revision + "-" + token + ".tmp");

        try {
            Files.createDirectories(dir);
            byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
            Files.write(temp, bytes);
            try {
                Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            } catch (AtomicMoveNotSupportedException ignored) {
                Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING);
            }
            String rel = rootDir.relativize(target).toString().replace('\\', '/');
            return new StoredFile(rel, sha256(bytes));
        } catch (IOException e) {
            deleteQuietlyPath(temp);
            throw new IllegalStateException("Failed to write snapshot: " + target, e);
        }
    }

    public String readText(String relativePath) {
        Path resolved = rootDir.resolve(relativePath).normalize();
        if (!resolved.startsWith(rootDir)) {
            throw new SecurityException("Path traversal blocked: " + relativePath);
        }
        try {
            return Files.readString(resolved, StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new IllegalStateException("Failed to read stored file: " + relativePath, e);
        }
    }

    public void deleteQuietly(String relativePath) {
        if (relativePath == null || relativePath.isBlank()) return;
        Path resolved = rootDir.resolve(relativePath).normalize();
        if (!resolved.startsWith(rootDir)) return;
        deleteQuietlyPath(resolved);
    }

    private void deleteQuietlyPath(Path path) {
        try {
            Files.deleteIfExists(path);
        } catch (IOException ignored) {
            // Best-effort cleanup of orphaned snapshot/temp file
        }
    }

    private String sha256(byte[] data) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(md.digest(data));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }
}
