package com.cceditor.server.project;

import com.cceditor.server.common.ApiException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;

import java.util.HashSet;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Mirrors packages/project-model/src/validate.ts on the Java backend so invalid or
 * unsupported-version snapshots are rejected BEFORE touching disk or database.
 */
@Component
public class ProjectSnapshotValidator {
    public static final String SUPPORTED_FORMAT_VERSION = "0.1.0";
    private static final Pattern SEMVER = Pattern.compile("^\\d+\\.\\d+\\.\\d+$");
    private static final Set<String> VALID_DEVICE_KINDS = Set.of("camera", "gate", "sensor", "generic");
    private static final Set<String> VALID_SCRIPT_KINDS = Set.of("editor", "runtime");

    public void validate(JsonNode root) {
        if (root == null || !root.isObject()) {
            throw badRequest("Project snapshot must be a JSON object");
        }
        requireNonEmptyString(root, "id", "id");
        requireNonEmptyString(root, "name", "name");

        JsonNode manifest = root.get("manifest");
        if (manifest == null || !manifest.isObject()) {
            throw badRequest("Missing manifest object");
        }
        String fmt = requireNonEmptyString(manifest, "formatVersion", "manifest.formatVersion");
        if (!SEMVER.matcher(fmt).matches()) {
            throw badRequest("Invalid semver manifest.formatVersion: " + fmt);
        }
        if (compareSemver(fmt, SUPPORTED_FORMAT_VERSION) > 0) {
            throw badRequest(
                    "Unsupported newer formatVersion '" + fmt + "' (max supported: '" + SUPPORTED_FORMAT_VERSION + "')"
            );
        }
        JsonNode rev = manifest.get("revision");
        if (rev == null || !rev.isIntegralNumber() || rev.asInt() < 1) {
            throw badRequest("manifest.revision must be a positive integer");
        }

        // Floors
        JsonNode floors = requireArray(root, "floors");
        if (floors.isEmpty()) {
            throw badRequest("floors must contain at least one floor");
        }
        Set<String> floorIds = new HashSet<>();
        for (int i = 0; i < floors.size(); i++) {
            JsonNode floor = floors.get(i);
            String path = "floors[" + i + "]";
            if (!floor.isObject()) throw badRequest(path + " must be an object");
            String fid = requireNonEmptyString(floor, "id", path + ".id");
            if (!floorIds.add(fid)) throw badRequest("Duplicate floor id: " + fid);
            requireFiniteNumber(floor, "elevation", path + ".elevation");
            requirePositiveNumber(floor, "widthMeters", path + ".widthMeters");
            requirePositiveNumber(floor, "depthMeters", path + ".depthMeters");
            requirePositiveNumber(floor, "scalePxPerMeter", path + ".scalePxPerMeter");
            requireFiniteNumber(floor, "rotationDeg", path + ".rotationDeg");
            JsonNode origin = floor.get("origin2D");
            if (origin == null || !origin.isObject()) throw badRequest(path + ".origin2D is required");
            requireFiniteNumber(origin, "x", path + ".origin2D.x");
            requireFiniteNumber(origin, "y", path + ".origin2D.y");
        }

        // objects3D
        JsonNode objects = requireArray(root, "objects3D");
        Set<String> objIds = new HashSet<>();
        for (int i = 0; i < objects.size(); i++) {
            JsonNode obj = objects.get(i);
            String path = "objects3D[" + i + "]";
            if (!obj.isObject()) throw badRequest(path + " must be an object");
            String oid = requireNonEmptyString(obj, "id", path + ".id");
            if (!objIds.add(oid)) throw badRequest("Duplicate object id: " + oid);
            requireNonEmptyString(obj, "businessId", path + ".businessId");
            String type = requireNonEmptyString(obj, "type", path + ".type");
            if (!VALID_DEVICE_KINDS.contains(type)) throw badRequest(path + ".type invalid: " + type);
            String fid = requireNonEmptyString(obj, "floorId", path + ".floorId");
            if (!floorIds.contains(fid)) throw badRequest(path + ".floorId unknown: " + fid);

            JsonNode transform = obj.get("transform");
            if (transform == null || !transform.isObject()) throw badRequest(path + ".transform required");
            validateVec3(transform.get("position"), path + ".transform.position", false);
            validateVec3(transform.get("rotation"), path + ".transform.rotation", false);
            validateVec3(transform.get("scale"), path + ".transform.scale", true);

            JsonNode mat = obj.get("material");
            if (mat == null || !mat.isObject()) throw badRequest(path + ".material required");
            requireNonEmptyString(mat, "color", path + ".material.color");
        }

        // nodes2D
        JsonNode nodes = requireArray(root, "nodes2D");
        Set<String> nodeIds = new HashSet<>();
        for (int i = 0; i < nodes.size(); i++) {
            JsonNode node = nodes.get(i);
            String path = "nodes2D[" + i + "]";
            if (!node.isObject()) throw badRequest(path + " must be an object");
            String nid = requireNonEmptyString(node, "id", path + ".id");
            if (!nodeIds.add(nid)) throw badRequest("Duplicate node id: " + nid);
            requireNonEmptyString(node, "businessId", path + ".businessId");
            String type = requireNonEmptyString(node, "type", path + ".type");
            if (!VALID_DEVICE_KINDS.contains(type)) throw badRequest(path + ".type invalid: " + type);
            String fid = requireNonEmptyString(node, "floorId", path + ".floorId");
            if (!floorIds.contains(fid)) throw badRequest(path + ".floorId unknown: " + fid);

            JsonNode tr = node.get("transform");
            if (tr == null || !tr.isObject()) throw badRequest(path + ".transform required");
            requireFiniteNumber(tr, "x", path + ".transform.x");
            requireFiniteNumber(tr, "y", path + ".transform.y");
            requireFiniteNumber(tr, "rotation", path + ".transform.rotation");
            requirePositiveNumber(tr, "width", path + ".transform.width");
            requirePositiveNumber(tr, "height", path + ".transform.height");
        }

        // effects
        JsonNode effects = requireArray(root, "effects");
        for (int i = 0; i < effects.size(); i++) {
            JsonNode eff = effects.get(i);
            String path = "effects[" + i + "]";
            if (!eff.isObject()) throw badRequest(path + " must be an object");
            requireNonEmptyString(eff, "id", path + ".id");
            requireStringField(eff, "vertexShader", path + ".vertexShader");
            requireStringField(eff, "fragmentShader", path + ".fragmentShader");
            requireArray(eff, "params");
        }

        // scripts
        JsonNode scripts = requireArray(root, "scripts");
        for (int i = 0; i < scripts.size(); i++) {
            JsonNode sc = scripts.get(i);
            String path = "scripts[" + i + "]";
            if (!sc.isObject()) throw badRequest(path + " must be an object");
            requireNonEmptyString(sc, "id", path + ".id");
            String kind = requireNonEmptyString(sc, "kind", path + ".kind");
            if (!VALID_SCRIPT_KINDS.contains(kind)) throw badRequest(path + ".kind invalid: " + kind);
            requireStringField(sc, "code", path + ".code");
            if (!sc.has("enabled") || !sc.get("enabled").isBoolean()) {
                throw badRequest(path + ".enabled must be boolean");
            }
        }

        // linkageRules
        requireArray(root, "linkageRules");

        // settings
        JsonNode settings = root.get("settings");
        if (settings == null || !settings.isObject()) {
            throw badRequest("Missing required settings object");
        }
        String activeFloor = requireNonEmptyString(settings, "activeFloorId", "settings.activeFloorId");
        if (!floorIds.contains(activeFloor)) {
            throw badRequest("settings.activeFloorId unknown: " + activeFloor);
        }
        if (!settings.has("syncPositionEnabled") || !settings.get("syncPositionEnabled").isBoolean()) {
            throw badRequest("settings.syncPositionEnabled must be boolean");
        }
        requirePositiveNumber(settings, "positionSyncEpsilon", "settings.positionSyncEpsilon");

        JsonNode cam = settings.get("defaultCamera");
        if (cam == null || !cam.isObject()) throw badRequest("settings.defaultCamera is required");
        validateNumberTuple3(cam.get("position"), "settings.defaultCamera.position");
        validateNumberTuple3(cam.get("target"), "settings.defaultCamera.target");
    }

    private void validateVec3(JsonNode node, String path, boolean requireNonZero) {
        if (node == null || !node.isObject()) throw badRequest(path + " must be an object");
        double x = requireFiniteNumber(node, "x", path + ".x");
        double y = requireFiniteNumber(node, "y", path + ".y");
        double z = requireFiniteNumber(node, "z", path + ".z");
        if (requireNonZero && (x == 0.0 || y == 0.0 || z == 0.0)) {
            throw badRequest(path + " components must be non-zero");
        }
    }

    private void validateNumberTuple3(JsonNode node, String path) {
        if (node == null || !node.isArray() || node.size() != 3) {
            throw badRequest(path + " must be a 3-element numeric array");
        }
        for (int i = 0; i < 3; i++) {
            JsonNode el = node.get(i);
            if (el == null || !el.isNumber() || !Double.isFinite(el.asDouble())) {
                throw badRequest(path + "[" + i + "] must be a finite number");
            }
        }
    }

    private JsonNode requireArray(JsonNode parent, String field) {
        JsonNode node = parent.get(field);
        if (node == null || !node.isArray()) {
            throw badRequest(field + " must be an array");
        }
        return node;
    }

    private String requireNonEmptyString(JsonNode parent, String field, String path) {
        JsonNode node = parent.get(field);
        if (node == null || !node.isString() || node.asString().isBlank()) {
            throw badRequest(path + " must be a non-empty string");
        }
        return node.asString();
    }

    private void requireStringField(JsonNode parent, String field, String path) {
        JsonNode node = parent.get(field);
        if (node == null || !node.isString()) {
            throw badRequest(path + " must be a string");
        }
    }

    private double requireFiniteNumber(JsonNode parent, String field, String path) {
        JsonNode node = parent.get(field);
        if (node == null || !node.isNumber() || !Double.isFinite(node.asDouble())) {
            throw badRequest(path + " must be a finite number");
        }
        return node.asDouble();
    }

    private void requirePositiveNumber(JsonNode parent, String field, String path) {
        double v = requireFiniteNumber(parent, field, path);
        if (v <= 0.0) {
            throw badRequest(path + " must be > 0");
        }
    }

    private int compareSemver(String a, String b) {
        String[] pa = a.split("\\.");
        String[] pb = b.split("\\.");
        for (int i = 0; i < 3; i++) {
            int va = Integer.parseInt(pa[i]);
            int vb = Integer.parseInt(pb[i]);
            if (va != vb) return Integer.compare(va, vb);
        }
        return 0;
    }

    private ApiException badRequest(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, message);
    }
}
