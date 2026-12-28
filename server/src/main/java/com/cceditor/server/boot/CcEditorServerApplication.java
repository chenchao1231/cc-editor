package com.cceditor.server.boot;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

@SpringBootApplication(scanBasePackages = "com.cceditor.server")
public class CcEditorServerApplication {
    public static void main(String[] args) {
        SpringApplication.run(CcEditorServerApplication.class, args);
    }
}
