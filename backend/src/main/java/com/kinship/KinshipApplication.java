package com.kinship;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.autoconfigure.security.servlet.UserDetailsServiceAutoConfiguration;

/**
 * 亲属关系地图 - Java Web 后端入口。
 *
 * 启动：mvn -f backend/pom.xml spring-boot:run
 * 打包：npm --prefix frontend run build && mvn -f backend/pom.xml package
 * 运行：java -jar backend/target/kinship-map.jar
 *
 * 排除默认用户自动配置：鉴权由 SecurityConfig + TokenAuthFilter 负责，
 * 不需要 Spring Boot 生成的内存用户和随机密码。
 */
@SpringBootApplication(exclude = UserDetailsServiceAutoConfiguration.class)
public class KinshipApplication {

    public static void main(String[] args) throws Exception {
        if (args.length > 0 && ("seed-demo".equals(args[0]) || "backup".equals(args[0]))) {
            System.exit(Cli.run(args));
            return;
        }
        SpringApplication.run(KinshipApplication.class, args);
    }
}