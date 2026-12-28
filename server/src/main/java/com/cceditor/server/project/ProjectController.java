package com.cceditor.server.project;

import com.cceditor.server.project.ProjectModels.*;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@RestController
@RequestMapping("/api/projects")
public class ProjectController {
    private final ProjectService projectService;
    private final ProjectPackageService packageService;

    public ProjectController(ProjectService projectService, ProjectPackageService packageService) {
        this.projectService = projectService;
        this.packageService = packageService;
    }

    @GetMapping
    public List<ProjectSummaryDto> list() {
        return projectService.listProjects();
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public ProjectDetailDto create(@RequestBody CreateProjectRequest req) {
        return projectService.createProject(req);
    }

    @GetMapping("/{id}")
    public ProjectDetailDto get(@PathVariable String id) {
        return projectService.getProject(id);
    }

    @PutMapping("/{id}")
    public ProjectDetailDto save(@PathVariable String id, @RequestBody SaveProjectRequest req) {
        return projectService.saveProject(id, req);
    }

    @GetMapping("/{id}/versions")
    public List<ProjectVersionDto> versions(@PathVariable String id) {
        return projectService.listVersions(id);
    }

    @GetMapping("/{id}/export")
    public ResponseEntity<byte[]> exportPackage(@PathVariable String id) {
        byte[] zip = packageService.exportCcProjectZip(id);
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + id + ".ccproject\"")
                .contentType(MediaType.APPLICATION_OCTET_STREAM)
                .body(zip);
    }
}
