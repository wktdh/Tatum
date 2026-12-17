import AppKit
import SwiftUI

@MainActor
final class ServerLauncher: ObservableObject {
    @Published var status = "正在启动本地服务…"
    @Published var running = false

    private var server: Process?
    private var openedBrowser = false
    private let address = URL(string: "http://localhost:5173")!

    func start() {
        guard server == nil else { return }

        do {
            let resources = Bundle.main.resourceURL!
            let applicationSupport = try FileManager.default.url(
                for: .applicationSupportDirectory,
                in: .userDomainMask,
                appropriateFor: nil,
                create: true
            ).appendingPathComponent("Tatum", isDirectory: true)

            try FileManager.default.createDirectory(
                at: applicationSupport,
                withIntermediateDirectories: true
            )
            try updateDistribution(from: resources, to: applicationSupport)

            let process = Process()
            process.executableURL = resources.appendingPathComponent("TatumServer")
            process.environment = ProcessInfo.processInfo.environment.merging([
                "TATUM_ROOT": applicationSupport.path,
                "TATUM_NO_OPEN": "1",
                "PORT": "5173"
            ]) { _, new in new }
            process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
            process.terminationHandler = { [weak self] process in
                Task { @MainActor in
                    self?.server = nil
                    self?.running = false
                    if process.terminationStatus != 0 {
                        self?.status = "本地服务已退出。请检查 5173 端口是否被其他程序占用。"
                    } else {
                        self?.status = "本地服务已停止"
                    }
                }
            }
            try process.run()
            server = process

            Task {
                await waitUntilReady()
            }
        } catch {
            status = "启动失败：\(error.localizedDescription)"
        }
    }

    private func updateDistribution(from resources: URL, to support: URL) throws {
        let manager = FileManager.default
        let bundledDist = resources.appendingPathComponent("dist", isDirectory: true)
        let installedDist = support.appendingPathComponent("dist", isDirectory: true)

        if manager.fileExists(atPath: installedDist.path) {
            try manager.removeItem(at: installedDist)
        }
        try manager.copyItem(at: bundledDist, to: installedDist)

        let installedSkill = support.appendingPathComponent("skills/gpt-images", isDirectory: true)
        if !manager.fileExists(atPath: installedSkill.path) {
            try manager.createDirectory(at: installedSkill.deletingLastPathComponent(), withIntermediateDirectories: true)
            try manager.copyItem(
                at: resources.appendingPathComponent("skills/gpt-images", isDirectory: true),
                to: installedSkill
            )
        }
    }

    private func waitUntilReady() async {
        for _ in 0..<60 {
            guard server?.isRunning == true else { return }
            if let (_, response) = try? await URLSession.shared.data(from: address),
               (response as? HTTPURLResponse)?.statusCode == 200 {
                running = true
                status = "Tatum 已启动，可在浏览器中开始创作。"
                if !openedBrowser {
                    openedBrowser = true
                    NSWorkspace.shared.open(address)
                }
                return
            }
            try? await Task.sleep(for: .milliseconds(500))
        }
        status = "服务仍在启动中。若 5173 端口已被占用，请先关闭占用该端口的程序。"
    }

    func openBrowser() {
        NSWorkspace.shared.open(address)
    }

    func stop() {
        server?.terminate()
        server = nil
        running = false
    }
}

@main
struct TatumLauncherApp: App {
    @StateObject private var launcher = ServerLauncher()

    var body: some Scene {
        WindowGroup {
            VStack(spacing: 18) {
                Image("TatumLogo")
                    .resizable()
                    .scaledToFit()
                    .frame(width: 96, height: 96)

                Text("Tatum")
                    .font(.title2.weight(.semibold))

                Text(launcher.status)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)

                HStack(spacing: 12) {
                    Button("打开浏览器") {
                        launcher.openBrowser()
                    }
                    .disabled(!launcher.running)

                    Button("退出 Tatum") {
                        launcher.stop()
                        NSApplication.shared.terminate(nil)
                    }
                }
            }
            .padding(28)
            .frame(width: 380)
            .onAppear {
                launcher.start()
            }
        }
        .windowResizability(.contentSize)
    }
}
