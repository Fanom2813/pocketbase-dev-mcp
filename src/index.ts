#!/usr/bin/env node
/**
 * PocketBase MCP Server
 *
 * Generates PocketBase management scripts for development projects.
 * Does NOT manage instances directly - only creates runnable scripts.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { $ } from "bun";
import { z } from "zod";
import { join } from "path";
import {
  readProjectConfig,
  writeProjectConfig,
  validateSetupInput,
  createProjectConfig,
  listProjectConfigs,
  getPocketBaseBinaryPath,
} from "./config.js";
import {
  generateAllScripts,
  getPlatform,
} from "./script-generator.js";
import type { ScriptContext } from "./types.js";

// Schema definitions for tool inputs
const SetupProjectSchema = z.object({
  projectPath: z.string().describe("Absolute path to project directory"),
  projectName: z
    .string()
    .optional()
    .describe("Optional project name (defaults to directory name)"),
  port: z
    .number()
    .optional()
    .describe("Optional port number (defaults to auto-assigned)"),
});

const GenerateScriptSchema = z.object({
  projectPath: z.string().describe("Absolute path to project directory"),
});

const ListProjectsSchema = z.object({
  searchPath: z
    .string()
    .optional()
    .describe("Optional path to search for projects (defaults to cwd)"),
});

const ReadLogsSchema = z.object({
  projectPath: z.string().describe("Absolute path to project directory"),
  search: z
    .string()
    .optional()
    .describe("Search pattern (grep) - returns only matching lines"),
  lines: z
    .number()
    .optional()
    .describe("Number of lines to return from the end (tail) - default 50, max 500"),
  ignoreCase: z
    .boolean()
    .optional()
    .describe("Case-insensitive search"),
});

/** Track projects with running processes for cleanup */
const monitoredProjects = new Set<string>();

const platform = getPlatform();

/**
 * Create and configure the MCP server
 */
const server = new Server(
  {
    name: "pocketbase-mcp",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

/**
 * List available tools
 */
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "setup-project",
        description:
          "Set up a new PocketBase project. Creates configuration and generates start/stop/status scripts.",
        inputSchema: {
          type: "object",
          properties: {
            projectPath: {
              type: "string",
              description: "Absolute path to project directory",
            },
            projectName: {
              type: "string",
              description: "Optional project name (defaults to directory name)",
            },
            port: {
              type: "number",
              description: "Optional port number (defaults to auto-assigned)",
            },
          },
          required: ["projectPath"],
        },
      },
      {
        name: "list-project-configs",
        description:
          "List all PocketBase project configurations found in a directory tree.",
        inputSchema: {
          type: "object",
          properties: {
            searchPath: {
              type: "string",
              description:
                "Optional path to search for projects (defaults to current working directory)",
            },
          },
        },
      },
      {
        name: "read-logs",
        description:
          "Read logs from a PocketBase project. Supports tail (last N lines) and grep (search). Returns max 500 lines to prevent context overflow. Log file is truncated on each launch.",
        inputSchema: {
          type: "object",
          properties: {
            projectPath: {
              type: "string",
              description: "Absolute path to project directory",
            },
            search: {
              type: "string",
              description: "Search pattern (grep) - returns only matching lines",
            },
            lines: {
              type: "number",
              description: "Number of lines to return from the end (tail) - default 50, max 500",
            },
            ignoreCase: {
              type: "boolean",
              description: "Case-insensitive search",
            },
          },
          required: ["projectPath"],
        },
      },
      {
        name: "start-pocketbase",
        description: "Start PocketBase for a project using native OS process management (macOS). Runs in background.",
        inputSchema: {
          type: "object",
          properties: {
            projectPath: {
              type: "string",
              description: "Absolute path to project directory",
            },
          },
          required: ["projectPath"],
        },
      },
      {
        name: "stop-pocketbase",
        description: "Stop PocketBase for a project. Kills the process by port.",
        inputSchema: {
          type: "object",
          properties: {
            projectPath: {
              type: "string",
              description: "Absolute path to project directory",
            },
          },
          required: ["projectPath"],
        },
      },
      {
        name: "status-pocketbase",
        description: "Check if PocketBase is running for a project.",
        inputSchema: {
          type: "object",
          properties: {
            projectPath: {
              type: "string",
              description: "Absolute path to project directory",
            },
          },
          required: ["projectPath"],
        },
      },
      {
        name: "query-sqlite",
        description: "Run a SQLite query against the PocketBase database (pb_data/data.db). Use with caution - read-only queries recommended.",
        inputSchema: {
          type: "object",
          properties: {
            projectPath: {
              type: "string",
              description: "Absolute path to project directory",
            },
            query: {
              type: "string",
              description: "SQLite query to execute (e.g., SELECT * FROM users LIMIT 10)",
            },
            format: {
              type: "string",
              enum: ["table", "json"],
              description: "Output format (default: table)",
            },
          },
          required: ["projectPath", "query"],
        },
      },
    ],
  };
});

/**
 * Handle tool calls
 */
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  switch (name) {
    case "setup-project": {
      const input = SetupProjectSchema.parse(args);
      const { projectPath, projectName, port } = await validateSetupInput(
        input
      );

      // Create or update config
      const config = createProjectConfig(projectName, port, projectPath);
      const configPath = await writeProjectConfig(projectPath, config);

      // Generate scripts
      const ctx: ScriptContext = {
        projectName: config.projectName,
        port: config.port,
        dataDir: config.dataDir,
        binaryPath: config.pocketbaseBinary,
        projectDir: projectPath,
        logFile: config.logFile,
        adminEmail: config.adminEmail,
        adminPassword: config.adminPassword,
      };

      const scripts = generateAllScripts(ctx, platform);
      const scriptPaths: string[] = [];

      for (const script of scripts) {
        const scriptPath = join(projectPath, script.name);
        await Bun.write(scriptPath, script.content);

        // Make executable on Unix systems using Bun's API
        if (platform !== "win32") {
          await $`chmod +x ${scriptPath}`.quiet();
        }

        scriptPaths.push(scriptPath);
      }

      // Create admin user directly using CLI (no need to start server)
      let adminCreated = false;
      try {
        const dataDir = join(projectPath, config.dataDir);
        await $`mkdir -p ${dataDir}`.quiet();
        await $`${config.pocketbaseBinary} superuser create ${config.adminEmail} ${config.adminPassword} --dir=${dataDir}`.quiet();
        adminCreated = true;
      } catch {
        // Admin might already exist or other error - continue
      }

      const isMac = platform === "darwin";
      const ext = platform === "win32" ? ".bat" : ".sh";

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                success: true,
                configPath,
                scripts: scriptPaths,
                admin: {
                  email: config.adminEmail,
                  password: config.adminPassword,
                  created: adminCreated,
                },
                project: {
                  name: config.projectName,
                  port: config.port,
                  dataDir: config.dataDir,
                },
                instructions: `PocketBase project "${config.projectName}" configured successfully!

Admin user: ${config.adminEmail} / ${config.adminPassword}
${adminCreated ? "(Admin created automatically)" : "(Admin creation skipped - may already exist)"}

Generated files:
${scriptPaths.map((p) => `  - ${p}`).join("\n")}

To use:
1. Start PocketBase:   ./pocketbase-start${ext}
2. Stop PocketBase:    ./pocketbase-stop${ext}
3. Check status:       ./pocketbase-status${ext}

Admin UI: http://127.0.0.1:${config.port}/_/
API:      http://127.0.0.1:${config.port}/api/`,
              },
              null,
              2
            ),
          },
        ],
      };
    }

    case "list-project-configs": {
      const input = ListProjectsSchema.parse(args);
      const projects = await listProjectConfigs(input.searchPath);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                count: projects.length,
                projects: projects.map((p) => ({
                  path: p.path,
                  name: p.config.projectName,
                  port: p.config.port,
                  dataDir: p.config.dataDir,
                  generatedAt: p.config.generatedAt,
                })),
              },
              null,
              2
            ),
          },
        ],
      };
    }

    case "read-logs": {
      const input = ReadLogsSchema.parse(args);
      const config = await readProjectConfig(input.projectPath);

      if (!config) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  error: "Project not configured",
                  message: "No .pocketbase.json found. Run setup-project first.",
                },
                null,
                2
              ),
            },
          ],
        };
      }

      const logPath = join(input.projectPath, config.logFile);
      const lines = Math.min(input.lines || 50, 500); // Max 500 lines

      // Check if log file exists
      const logFile = Bun.file(logPath);
      if (!(await logFile.exists())) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  error: "Log file not found",
                  logPath,
                  message: "Start PocketBase first to generate logs.",
                },
                null,
                2
              ),
            },
          ],
        };
      }

      try {
        let result: string;

        if (input.search) {
          // Use grep with optional case-insensitive flag, then tail
          const grepFlag = input.ignoreCase ? "-i" : "";
          result = await $`grep ${grepFlag} ${input.search} ${logPath} | tail -n ${lines}`.text();
        } else {
          // Just tail the last N lines
          result = await $`tail -n ${lines} ${logPath}`.text();
        }

        // Count lines returned
        const linesReturned = result ? result.split("\n").filter((l) => l).length : 0;

        // Safety: if result is still too large, truncate it
        const MAX_SIZE = 100 * 1024; // 100KB
        let truncated = false;
        if (result.length > MAX_SIZE) {
          result = result.slice(-MAX_SIZE);
          // Find first newline to avoid cutting mid-line
          const firstNewline = result.indexOf("\n");
          if (firstNewline > 0) {
            result = result.slice(firstNewline + 1);
          }
          truncated = true;
        }

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  project: config.projectName,
                  logPath,
                  search: input.search || null,
                  linesRequested: lines,
                  linesReturned,
                  truncated,
                  content: result || "(no matching logs)",
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error) {
        // grep returns exit code 1 when no matches found
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  project: config.projectName,
                  logPath,
                  search: input.search || null,
                  linesReturned: 0,
                  content: "(no matching logs)",
                },
                null,
                2
              ),
            },
          ],
        };
      }
    }

    case "start-pocketbase": {
      const input = GenerateScriptSchema.parse(args);
      const config = await readProjectConfig(input.projectPath);

      if (!config) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { error: "Project not configured", message: "Run setup-project first." },
                null,
                2
              ),
            },
          ],
        };
      }

      // Check if already running
      const pidOnPort = await $`lsof -ti :${config.port}`.quiet().nothrow().text();
      if (pidOnPort) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: false,
                  message: `PocketBase already running on port ${config.port} (PID: ${pidOnPort.trim()})`,
                  adminUi: `http://127.0.0.1:${config.port}/_/`,
                },
                null,
                2
              ),
            },
          ],
        };
      }

      // Use the start script
      const startScript = join(input.projectPath, "pocketbase-start.sh");

      // Check binary exists
      const binaryExists = await Bun.file(config.pocketbaseBinary).exists();
      if (!binaryExists) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: false,
                  error: "PocketBase binary not found",
                  binaryPath: config.pocketbaseBinary,
                  message: "Download PocketBase from https://pocketbase.io/docs/ and place it in the project directory or PATH.",
                },
                null,
                2
              ),
            },
          ],
        };
      }

      try {
        const proc = await $`cd ${input.projectPath} && ${startScript}`.nothrow();
        if (proc.exitCode !== 0) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    success: false,
                    error: "Start script failed",
                    exitCode: proc.exitCode,
                    stderr: proc.stderr.toString(),
                    stdout: proc.stdout.toString(),
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }
        monitoredProjects.add(input.projectPath);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  success: true,
                  message: proc.stdout.toString(),
                  project: config.projectName,
                  port: config.port,
                  adminUi: `http://127.0.0.1:${config.port}/_/`,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { success: false, error: String(error) },
                null,
                2
              ),
            },
          ],
        };
      }
    }

    case "stop-pocketbase": {
      const input = GenerateScriptSchema.parse(args);
      const config = await readProjectConfig(input.projectPath);

      if (!config) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { error: "Project not configured", message: "Run setup-project first." },
                null,
                2
              ),
            },
          ],
        };
      }

      // Find process by port
      const pidOnPort = await $`lsof -ti :${config.port}`.quiet().nothrow().text();
      if (!pidOnPort) {
        monitoredProjects.delete(input.projectPath);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { success: true, message: "PocketBase was not running" },
                null,
                2
              ),
            },
          ],
        };
      }

      const pid = parseInt(pidOnPort.trim(), 10);
      try {
        // Try graceful kill first
        await $`kill ${pid}`.quiet().nothrow();
        await new Promise(r => setTimeout(r, 1000));

        // Check if still running
        const checkResult = await $`kill -0 ${pid}`.quiet().nothrow();
        if (checkResult.exitCode === 0) {
          // Force kill
          await $`kill -9 ${pid}`.quiet();
        }

        // Clean up PID file
        await $`rm -f ${join(input.projectPath, ".pocketbase.pid")}`.quiet().nothrow();
        monitoredProjects.delete(input.projectPath);

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { success: true, message: `PocketBase stopped (PID: ${pid})` },
                null,
                2
              ),
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { success: false, error: String(error) },
                null,
                2
              ),
            },
          ],
        };
      }
    }

    case "status-pocketbase": {
      const input = GenerateScriptSchema.parse(args);
      const config = await readProjectConfig(input.projectPath);

      if (!config) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { error: "Project not configured", message: "Run setup-project first." },
                null,
                2
              ),
            },
          ],
        };
      }

      const pidOnPort = await $`lsof -ti :${config.port}`.quiet().nothrow().text();
      const running = !!pidOnPort;

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                project: config.projectName,
                port: config.port,
                running,
                pid: pidOnPort ? parseInt(pidOnPort.trim(), 10) : undefined,
                adminUi: running ? `http://127.0.0.1:${config.port}/_/` : undefined,
              },
              null,
              2
            ),
          },
        ],
      };
    }

    case "query-sqlite": {
      const input = z.object({
        projectPath: z.string(),
        query: z.string(),
        format: z.enum(["table", "json"]).optional().default("table"),
      }).parse(args);

      const config = await readProjectConfig(input.projectPath);
      if (!config) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { error: "Project not configured", message: "Run setup-project first." },
                null,
                2
              ),
            },
          ],
        };
      }

      const dbPath = join(input.projectPath, config.dataDir, "data.db");
      const dbFile = Bun.file(dbPath);
      if (!(await dbFile.exists())) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { error: "Database not found", dbPath, message: "Start PocketBase first to create the database." },
                null,
                2
              ),
            },
          ],
        };
      }

      try {
        // Security: Block destructive operations
        const forbidden = /\b(DELETE|DROP|UPDATE|INSERT|ALTER|CREATE|TRUNCATE|REPLACE)\b/i;
        if (forbidden.test(input.query)) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  { error: "Query not allowed", message: "Only SELECT queries are allowed for safety." },
                  null,
                  2
                ),
              },
            ],
          };
        }

        const mode = input.format === "json" ? "-json" : "-table";
        const result = await $`sqlite3 ${dbPath} ${mode} ${input.query}`.quiet().nothrow().text();

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  project: config.projectName,
                  dbPath,
                  query: input.query,
                  format: input.format,
                  result: result || "(no results)",
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { error: "Query failed", message: String(error) },
                null,
                2
              ),
            },
          ],
        };
      }
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
});

/**
 * Kill all monitored processes - SYNCHRONOUS version for exit handler
 */
function killAllProcessesSync(): void {
  const { execSync } = require("child_process");
  for (const projectPath of monitoredProjects) {
    try {
      const pidFile = join(projectPath, ".pocketbase.pid");
      if (require("fs").existsSync(pidFile)) {
        const pid = require("fs").readFileSync(pidFile, "utf-8").trim();
        try {
          execSync(`kill -9 ${pid} 2>/dev/null`);
        } catch {}
        try {
          require("fs").unlinkSync(pidFile);
        } catch {}
      }
    } catch {
      // Ignore errors
    }
  }
}

/**
 * Cleanup function to kill monitored processes on shutdown - ASYNC version
 */
async function cleanupMonitoredProcesses(): Promise<void> {
  for (const projectPath of monitoredProjects) {
    try {
      const config = await readProjectConfig(projectPath);
      if (!config) continue;

      const pidOnPort = await $`lsof -ti :${config.port}`.quiet().nothrow().text();
      if (pidOnPort) {
        const pid = parseInt(pidOnPort.trim(), 10);
        await $`kill -9 ${pid}`.quiet().nothrow();
      }
      await $`rm -f ${join(projectPath, ".pocketbase.pid")}`.quiet().nothrow();
    } catch {
      // Ignore cleanup errors
    }
  }
  monitoredProjects.clear();
}

/**
 * Start the server
 */
async function main() {
  // Set up cleanup handlers
  let isShuttingDown = false;

  const asyncCleanup = async (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.error(`[PocketBase MCP] Received ${signal}, cleaning up...`);
    await cleanupMonitoredProcesses();
    process.exit(0);
  };

  // Async handlers for signals
  process.on("SIGTERM", () => asyncCleanup("SIGTERM"));
  process.on("SIGINT", () => asyncCleanup("SIGINT"));

  // Sync handler for exit (no async allowed)
  process.on("exit", () => {
    console.error("[PocketBase MCP] Exiting, killing processes...");
    killAllProcessesSync();
  });

  // Handle uncaught errors - cleanup then exit
  process.on("uncaughtException", async (err) => {
    console.error("[PocketBase MCP] Uncaught exception:", err);
    await asyncCleanup("uncaughtException");
  });

  process.on("unhandledRejection", async (reason) => {
    console.error("[PocketBase MCP] Unhandled rejection:", reason);
    await asyncCleanup("unhandledRejection");
  });

  // beforeExit allows async cleanup
  process.on("beforeExit", async () => {
    if (!isShuttingDown) {
      await asyncCleanup("beforeExit");
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("PocketBase MCP Server running on stdio");
}

main().catch(async (error) => {
  console.error("Fatal error:", error);
  await cleanupMonitoredProcesses();
  process.exit(1);
});
