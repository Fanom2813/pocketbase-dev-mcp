/**
 * Type definitions for PocketBase MCP
 */

export interface ProjectConfig {
  /** Project name identifier */
  projectName: string;
  /** Port number for PocketBase instance */
  port: number;
  /** Data directory path (relative to project root) */
  dataDir: string;
  /** Absolute path to PocketBase binary */
  pocketbaseBinary: string;
  /** When the config was generated */
  generatedAt: string;
  /** Log file path (relative to project root) */
  logFile: string;
  /** Default admin email */
  adminEmail: string;
  /** Default admin password */
  adminPassword: string;
}

export interface SetupProjectInput {
  /** Absolute path to project directory */
  projectPath: string;
  /** Optional project name (defaults to directory name) */
  projectName?: string;
  /** Optional port (defaults to auto-assigned) */
  port?: number;
}

export interface SetupProjectOutput {
  /** Path to generated config file */
  configPath: string;
  /** List of generated script paths */
  scripts: string[];
  /** Instructions for the user */
  instructions: string;
}

export interface GeneratedScript {
  /** Absolute path to script file */
  scriptPath: string;
  /** Script content */
  content: string;
}

export interface ScriptContext {
  /** Project name */
  projectName: string;
  /** Port number */
  port: number;
  /** Data directory (relative) */
  dataDir: string;
  /** Absolute path to PocketBase binary */
  binaryPath: string;
  /** Project directory (absolute) */
  projectDir: string;
  /** Log file path (relative) */
  logFile: string;
  /** Default admin email */
  adminEmail: string;
  /** Default admin password */
  adminPassword: string;
}

export interface ReadLogsInput {
  /** Absolute path to project directory */
  projectPath: string;
  /** Search pattern (grep) - returns only matching lines */
  search?: string;
  /** Number of lines to return from the end (tail) - default 50, max 500 */
  lines?: number;
  /** Case-insensitive search */
  ignoreCase?: boolean;
}

/** Active process tracking for managed PocketBase instances */
export interface ManagedProcess {
  /** Project path */
  projectPath: string;
  /** Bun subprocess handle */
  process: import("bun").Subprocess;
  /** PID of the process */
  pid: number;
  /** Port number */
  port: number;
  /** When the process was started */
  startedAt: string;
}

/** Process status information */
export interface ProcessStatus {
  running: boolean;
  pid?: number;
  port: number;
  startTime?: string;
}

export type Platform = "darwin" | "linux" | "win32";
