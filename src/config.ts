/**
 * Project configuration management
 * Optimized for Bun runtime
 */
import { join, dirname, basename } from "path";
import { fileURLToPath } from "url";
import { stat, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import type { ProjectConfig, SetupProjectInput, SetupProjectOutput } from "./types.js";

const CONFIG_FILENAME = ".pocketbase.json";
const PORT_RANGE = 100;

// Load from .env file (Bun auto-loads .env in project root)
const STARTING_PORT = parseInt(Bun.env.STARTING_PORT || "8090", 10);
const DEFAULT_ADMIN_EMAIL = Bun.env.DEFAULT_ADMIN_EMAIL || "admin@local.dev";
const DEFAULT_ADMIN_PASSWORD = Bun.env.DEFAULT_ADMIN_PASSWORD || "admin123456";

/** Get __dirname equivalent in ESM */
function getDirname(): string {
  try {
    const __filename = fileURLToPath(import.meta.url);
    return dirname(__filename);
  } catch {
    return process.cwd();
  }
}

/** Get PocketBase binary path - env var first, then search */
export function getPocketBaseBinaryPath(projectPath?: string): string {
  // Check env var first (highest priority)
  const envBinary = Bun.env.POCKETBASE_BINARY;
  if (envBinary) {
    // If it's just a name (no path), search for it
    if (!envBinary.includes("/")) {
      return envBinary; // Will be found via PATH or fallback
    }
    // If it's a full path, use it directly
    return envBinary;
  }

  const __dirname = getDirname();

  const possiblePaths: string[] = [
    // Project directory
    ...(projectPath ? [join(projectPath, "pocketbase")] : []),
    // MCP server directory
    join(__dirname, "pocketbase"),
    // MCP server parent (for dist/.. scenarios)
    join(__dirname, "..", "pocketbase"),
    // Current working directory
    join(process.cwd(), "pocketbase"),
    // System paths
    "/usr/local/bin/pocketbase",
    "/opt/homebrew/bin/pocketbase",
    join(process.env.HOME || "~", "pocketbase"),
    join(process.env.HOME || "~", "bin", "pocketbase"),
  ];

  for (const path of possiblePaths) {
    if (existsSync(path)) {
      return path;
    }
  }

  // Fallback - assumes "pocketbase" is in PATH
  return "pocketbase";
}

/** Read project configuration from directory using Bun.file */
export async function readProjectConfig(
  projectPath: string
): Promise<ProjectConfig | null> {
  try {
    const configPath = join(projectPath, CONFIG_FILENAME);
    const file = Bun.file(configPath);
    if (!(await file.exists())) return null;
    return await file.json() as ProjectConfig;
  } catch {
    return null;
  }
}

/** Write project configuration using Bun.write */
export async function writeProjectConfig(
  projectPath: string,
  config: ProjectConfig
): Promise<string> {
  const configPath = join(projectPath, CONFIG_FILENAME);
  await Bun.write(configPath, JSON.stringify(config, null, 2));
  return configPath;
}

/** Find an available port by checking existing configs using Bun APIs */
export async function findAvailablePort(): Promise<number> {
  const usedPorts = new Set<number>();

  // Scan common project directories for existing configs using Bun's glob
  const homeDir = process.env.HOME || process.env.USERPROFILE || "/tmp";

  try {
    for await (const file of new Bun.Glob("{*,*/*,*/*/*}/.pocketbase.json").scan({
      cwd: homeDir,
      absolute: true,
      onlyFiles: true,
    })) {
      try {
        const config = await readProjectConfig(dirname(file));
        if (config) {
          usedPorts.add(config.port);
        }
      } catch {
        // Skip invalid configs
      }
    }
  } catch {
    // Ignore permission errors during scan
  }

  // Find first available port in range
  for (let port = STARTING_PORT; port < STARTING_PORT + PORT_RANGE; port++) {
    if (!usedPorts.has(port)) {
      return port;
    }
  }

  // Fallback to random port in range if all taken
  return (
    STARTING_PORT + Math.floor(Math.random() * PORT_RANGE)
  );
}

/** Generate default project name from path */
export function generateProjectName(projectPath: string): string {
  return basename(projectPath) || "pocketbase-project";
}

/** Validate and normalize setup input - auto-creates directory if needed */
export async function validateSetupInput(
  input: SetupProjectInput
): Promise<{
  projectPath: string;
  projectName: string;
  port: number;
}> {
  // Check if path exists, create if not
  try {
    const stats = await stat(input.projectPath);
    if (!stats.isDirectory()) {
      throw new Error(`Project path exists but is not a directory: ${input.projectPath}`);
    }
  } catch (error: any) {
    if (error.code === 'ENOENT') {
      // Directory doesn't exist, create it
      await mkdir(input.projectPath, { recursive: true });
    } else {
      throw error;
    }
  }

  const projectName = input.projectName || generateProjectName(input.projectPath);
  const port = input.port || (await findAvailablePort());

  return {
    projectPath: input.projectPath,
    projectName,
    port,
  };
}

/** Create default project configuration */
export function createProjectConfig(
  projectName: string,
  port: number,
  projectPath?: string
): ProjectConfig {
  return {
    projectName,
    port,
    dataDir: "./pb_data",
    pocketbaseBinary: getPocketBaseBinaryPath(projectPath),
    generatedAt: new Date().toISOString(),
    logFile: "./pocketbase.log",
    adminEmail: DEFAULT_ADMIN_EMAIL,
    adminPassword: DEFAULT_ADMIN_PASSWORD,
  };
}

/** List all project configs in a directory using Bun's Glob API */
export async function listProjectConfigs(
  searchPath?: string
): Promise<Array<{ path: string; config: ProjectConfig }>> {
  const results: Array<{ path: string; config: ProjectConfig }> = [];
  const startPath = searchPath || process.cwd();

  // Use Bun's fast glob to find all config files (limited depth via glob pattern)
  for await (const file of new Bun.Glob("{*,*/*,*/*/*,*/*/*/*}/.pocketbase.json").scan({
    cwd: startPath,
    absolute: true,
    onlyFiles: true,
  })) {
    try {
      const config = await readProjectConfig(dirname(file));
      if (config) {
        results.push({ path: dirname(file), config });
      }
    } catch {
      // Skip invalid configs
    }
  }

  return results;
}
