package com.cceditor.server.project;

import com.cceditor.server.project.ProjectModels.ProjectDetailDto;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * Generates an editable .ccproject ZIP container following Section 5.1 layout.
 */
@Service
public class ProjectPackageService {
    private final ProjectService projectService;
    private final JsonMapper jsonMapper;

    public ProjectPackageService(ProjectService projectService, JsonMapper jsonMapper) {
        this.projectService = projectService;
        this.jsonMapper = jsonMapper;
    }

    public byte[] exportCcProjectZip(String projectId) {
        ProjectDetailDto detail = projectService.getProject(projectId);
        JsonNode root = detail.snapshot();

        try (ByteArrayOutputStream baos = new ByteArrayOutputStream();
             ZipOutputStream zos = new ZipOutputStream(baos, StandardCharsets.UTF_8)) {

            writeJsonEntry(zos, "manifest.json", root.path("manifest"));
            writeJsonEntry(zos, "project.json", root);
            writeJsonEntry(zos, "scenes/default.json", root.path("objects3D"));
            writeJsonEntry(zos, "displays/default.json", root.path("nodes2D"));
            writeJsonEntry(zos, "effects/default.json", root.path("effects"));
            writeJsonEntry(zos, "events/linkages.json", root.path("linkageRules"));

            JsonNode scripts = root.path("scripts");
            if (scripts.isArray()) {
                for (JsonNode script : scripts) {
                    String kind = script.path("kind").asString("runtime");
                    String id = script.path("id").asString("script");
                    String code = script.path("code").asString("");
                    writeTextEntry(zos, "scripts/" + kind + "/" + id + ".js", code);
                }
            }

            JsonNode effects = root.path("effects");
            if (effects.isArray()) {
                for (JsonNode eff : effects) {
                    String id = eff.path("id").asString("effect");
                    if (eff.has("vertexShader")) {
                        writeTextEntry(zos, "shaders/" + id + ".vert.glsl", eff.path("vertexShader").asString(""));
                    }
                    if (eff.has("fragmentShader")) {
                        writeTextEntry(zos, "shaders/" + id + ".frag.glsl", eff.path("fragmentShader").asString(""));
                    }
                }
            }

            zos.finish();
            return baos.toByteArray();
        } catch (IOException e) {
            throw new IllegalStateException("Failed to build .ccproject archive for " + projectId, e);
        }
    }

    private void writeJsonEntry(ZipOutputStream zos, String path, JsonNode node) throws IOException {
        writeTextEntry(zos, path, jsonMapper.writerWithDefaultPrettyPrinter().writeValueAsString(node));
    }

    private void writeTextEntry(ZipOutputStream zos, String path, String content) throws IOException {
        zos.putNextEntry(new ZipEntry(path));
        zos.write(content.getBytes(StandardCharsets.UTF_8));
        zos.closeEntry();
    }
}
