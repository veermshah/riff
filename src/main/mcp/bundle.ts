import { strToU8, zipSync } from 'fflate'
import { TOOLS } from '@shared/connector/tools'

/**
 * Riff's extension for the Claude app, as one .mcpb file: a zip with the
 * bridge and a manifest. Claude runs it with the Node it brings along.
 * https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md
 */
export function makeBundle(bridge: Uint8Array, folder: string, version: string): Uint8Array {
  const manifest = {
    manifest_version: '0.3',
    name: 'riff',
    display_name: 'Riff',
    version,
    description: 'Write lyrics, melodies and whole sections into the song that is open in Riff.',
    long_description: 'Works with the Riff app on this computer. Open a song in Riff, then ask Claude to write into it. Everything it does shows up in Riff at once and can be undone there. Nothing is sent anywhere but to Claude.',
    author: { name: 'Riff' },
    repository: { type: 'git', url: 'https://github.com/veermshah/riff.git' },
    server: {
      type: 'node',
      entry_point: 'server/index.mjs',
      // The folder where Riff on this computer leaves its address; the bundle itself holds no secrets.
      mcp_config: { command: 'node', args: ['${__dirname}/server/index.mjs', folder] }
    },
    tools: TOOLS.map(({ name, description }) => ({ name, description })),
    keywords: ['music', 'songwriting', 'lyrics'],
    license: 'MIT',
    compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: '>=18.0.0' } }
  }
  return zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest, null, 2)), 'server/index.mjs': bridge }, { level: 9 })
}

const posix = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`)
const windows = (s: string) => (/^[\w@%+=:,./\\-]+$/.test(s) ? s : `"${s}"`)

/**
 * What to type to add the bridge to Claude Code or Codex. They start Riff's
 * own program with a switch that makes it plain Node, so nobody has to
 * install that.
 */
export function commands(program: string, script: string, platform: NodeJS.Platform): { claude: string; codex: string } {
  const quote = platform === 'win32' ? windows : posix
  const run = `--env ELECTRON_RUN_AS_NODE=1 -- ${quote(program)} ${quote(script)}`
  return { claude: `claude mcp add riff --scope user ${run}`, codex: `codex mcp add riff ${run}` }
}
