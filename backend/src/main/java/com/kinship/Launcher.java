package com.kinship;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Collections;
import java.util.List;
import java.util.Scanner;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;

/**
 * 控制台菜单启动器：在 VS Code 里直接 Run 这个类即可。
 *
 * 1. 启动局域网服务
 * 2. 启动公网服务（Cloudflare，失败自动改用 Serveo，并显示公网地址）
 * 3. 停止公网隧道
 * 4. 停止全部
 * 0. 退出
 */
public final class Launcher {

    private static final int PORT = 8000;
    private static final Pattern TUNNEL_URL = Pattern.compile(
            "https://[a-z0-9.-]+\\.(?:trycloudflare\\.com|serveousercontent\\.com)");

    // 虚拟网卡 / VPN 的名称关键字：这些地址手机通常访问不到
    private static final List<String> VIRTUAL_HINTS = List.of(
            "radmin", "vpn", "virtual", "vmware", "vbox", "hyper-v", "vethernet",
            "tailscale", "zerotier", "bluetooth", "teredo", "isatap", "loopback");

    private static ConfigurableApplicationContext context;
    private static volatile Process tunnel;
    private static volatile String publicUrl;
    private static volatile boolean urlPrinted;
    private static volatile boolean replacing;

    private Launcher() {}

    public static void main(String[] args) {
        Path root = findProjectRoot();
        if (System.getProperty("KINSHIP_DB") == null && System.getenv("KINSHIP_DB") == null) {
            System.setProperty("KINSHIP_DB", root.resolve("data").resolve("family.db").toString());
        }

        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            if (tunnel != null) tunnel.destroy();
        }));

        Scanner in = new Scanner(System.in, StandardCharsets.UTF_8);
        while (true) {
            System.out.println();
            System.out.println("=========== 亲属关系地图启动器 ===========");
            System.out.println(" 1. 启动局域网服务（本机 + 局域网）");
            System.out.println(" 2. 启动公网服务（显示公网访问地址）");
            System.out.println(" 3. 停止公网隧道");
            System.out.println(" 4. 停止全部服务");
            System.out.println(" 0. 退出");
            System.out.print("请选择：");
            if (!in.hasNextLine()) break;
            String choice = in.nextLine().trim();
            try {
                switch (choice) {
                    case "1" -> startServer();
                    case "2" -> startPublic();
                    case "3" -> stopPublic();
                    case "4" -> stopAll();
                    case "0" -> {
                        stopAll();
                        return;
                    }
                    default -> System.out.println("无效选项");
                }
            } catch (Exception e) {
                System.out.println("操作失败：" + rootMessage(e));
            }
        }
        stopAll();
    }

    /* ---------------- 服务 ---------------- */

    private static void startServer() {
        if (context != null) {
            System.out.println("后端已经在运行。");
            printAddresses();
            return;
        }
        if (portInUse()) {
            System.out.println("8000 端口已有服务在运行，直接使用它。");
            printAddresses();
            return;
        }
        System.out.println("正在启动 Java 后端 ...");
        context = new SpringApplicationBuilder(KinshipApplication.class).run();
        printAddresses();
    }

    private static void printAddresses() {
        System.out.println();
        System.out.println("本机访问：  http://127.0.0.1:" + PORT);
        String ip = primaryLanAddress();
        if (ip != null) {
            System.out.println("局域网访问：http://" + ip + ":" + PORT);
        }
        System.out.println();
    }

    /** 只取一张真实网卡（优先 Wi-Fi / 以太网），跳过 Radmin、VPN、虚拟网卡。 */
    private static String primaryLanAddress() {
        String fallback = null;
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                String label = ((ni.getDisplayName() == null ? "" : ni.getDisplayName()) + " " + ni.getName())
                        .toLowerCase();
                if (VIRTUAL_HINTS.stream().anyMatch(label::contains)) continue;
                boolean preferred = label.contains("wi-fi") || label.contains("wifi")
                        || label.contains("wlan") || label.contains("ethernet")
                        || label.contains("以太网");
                for (InetAddress addr : Collections.list(ni.getInetAddresses())) {
                    if (!(addr instanceof Inet4Address) || addr.isLoopbackAddress() || addr.isLinkLocalAddress()) {
                        continue;
                    }
                    if (preferred) return addr.getHostAddress();
                    if (fallback == null) fallback = addr.getHostAddress();
                }
            }
        } catch (Exception ignored) {
            // 取不到网卡就不显示局域网地址
        }
        return fallback;
    }

    /* ---------------- 公网隧道 ---------------- */

    private static void startPublic() {
        if (tunnel != null && tunnel.isAlive()) {
            if (publicUrl != null) System.out.println("公网访问地址：" + publicUrl);
            else System.out.println("隧道已在运行，正在等待公网地址 ...");
            return;
        }
        if (context == null && !portInUse()) startServer();
        if (context == null && !portInUse()) {
            System.out.println("后端没有启动，无法开启公网访问。");
            return;
        }

        Path exe = Path.of(AppConfig.prop("CLOUDFLARED", "D:\\Tools\\cloudflared\\cloudflared.exe"));
        if (Files.exists(exe)) {
            System.out.println("尝试 Cloudflare Quick Tunnel ...");
            if (tryTunnel("Cloudflare", () -> new ProcessBuilder(
                    exe.toString(), "tunnel", "--url", "http://127.0.0.1:" + PORT, "--no-autoupdate")
                    .redirectErrorStream(true).start())) {
                return;
            }
            stopTunnelQuietly();
            System.out.println("Cloudflare 暂时不可用，改用 Serveo ...");
        } else {
            System.out.println("没有找到 cloudflared：" + exe + "，改用 Serveo ...");
        }

        if (tryTunnel("Serveo", () -> new ProcessBuilder(
                "ssh", "-T",
                "-o", "StrictHostKeyChecking=accept-new",
                "-o", "ServerAliveInterval=30",
                "-o", "ExitOnForwardFailure=yes",
                "-R", "80:127.0.0.1:" + PORT,
                "serveo.net")
                .redirectErrorStream(true).start())) {
            System.out.println("提示：Serveo 匿名隧道约 10 分钟有效，过期后重新选择 2 即可。");
            return;
        }

        stopTunnelQuietly();
        System.out.println("公网隧道没有成功，请稍后重试（Cloudflare 可能限流）。");
    }

    @FunctionalInterface
    private interface TunnelStarter {
        Process start() throws Exception;
    }

    /** 启动隧道并最多等 20 秒拿到公网地址。 */
    private static boolean tryTunnel(String kind, TunnelStarter starter) {
        Process proc;
        try {
            proc = starter.start();
        } catch (Exception e) {
            System.out.println("启动 " + kind + " 失败：" + rootMessage(e));
            return false;
        }
        publicUrl = null;
        urlPrinted = false;
        replacing = false;
        tunnel = proc;

        Thread reader = new Thread(() -> readTunnelOutput(proc, kind), kind + "-output");
        reader.setDaemon(true);
        reader.start();

        for (int i = 0; i < 40; i++) {
            if (publicUrl != null) return true;
            if (!proc.isAlive()) break;
            try {
                Thread.sleep(500);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            }
        }
        return publicUrl != null;
    }

    private static void readTunnelOutput(Process proc, String kind) {
        try (BufferedReader r = new BufferedReader(
                new InputStreamReader(proc.getInputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = r.readLine()) != null) {
                Matcher m = TUNNEL_URL.matcher(line);
                if (m.find() && !urlPrinted && tunnel == proc) {
                    urlPrinted = true;
                    publicUrl = m.group();
                    System.out.println();
                    System.out.println("================================================");
                    System.out.println("  公网访问地址（" + kind + "）：");
                    System.out.println("  " + publicUrl);
                    System.out.println("================================================");
                    System.out.println();
                } else if (!replacing && (line.contains("ERR") || line.contains("failed") || line.contains("denied"))) {
                    System.out.println("[" + kind + "] " + line);
                }
            }
        } catch (Exception ignored) {
            // 进程被停止时流会关闭
        }
    }

    private static void stopTunnelQuietly() {
        replacing = true;
        if (tunnel != null) {
            tunnel.destroy();
            tunnel = null;
        }
        publicUrl = null;
    }

    private static void stopPublic() {
        if (tunnel == null) {
            System.out.println("公网隧道没有运行。");
            return;
        }
        stopTunnelQuietly();
        System.out.println("公网隧道已停止。");
    }

    private static void stopAll() {
        if (tunnel != null) stopTunnelQuietly();
        if (context != null) {
            context.close();
            context = null;
            System.out.println("后端已停止。");
        }
    }

    /* ---------------- 小工具 ---------------- */

    private static boolean portInUse() {
        try (Socket s = new Socket()) {
            s.connect(new InetSocketAddress("127.0.0.1", PORT), 500);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static Path findProjectRoot() {
        Path p = Path.of("").toAbsolutePath();
        for (int i = 0; i < 5 && p != null; i++) {
            if (Files.isDirectory(p.resolve("frontend")) && Files.isDirectory(p.resolve("backend"))) {
                return p;
            }
            p = p.getParent();
        }
        return Path.of("").toAbsolutePath();
    }

    private static String rootMessage(Throwable e) {
        Throwable t = e;
        while (t.getCause() != null) t = t.getCause();
        return t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage();
    }
}