package com.kinship;

import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/** 默认同源；只有配置了 KINSHIP_CORS_ORIGINS 才开放跨域。 */
@Configuration
public class WebConfig implements WebMvcConfigurer {

    private final AppConfig config;

    public WebConfig(AppConfig config) {
        this.config = config;
    }

    @Override
    public void addCorsMappings(CorsRegistry registry) {
        if (config.corsOrigins().isEmpty()) return;
        registry.addMapping("/api/**")
                .allowedOrigins(config.corsOrigins().toArray(String[]::new))
                .allowedMethods("*")
                .allowedHeaders("*")
                .allowCredentials(false);
    }
}