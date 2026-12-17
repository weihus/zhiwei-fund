import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const production = new URL('../wrangler.production.jsonc', import.meta.url)
if (!existsSync(production)) {
  console.error('缺少 wrangler.production.jsonc。请从 wrangler.app.jsonc 复制，并配置目标 Worker 和已有 D1 绑定后再发布。')
  process.exit(1)
}

const cli = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url))
const result = spawnSync(process.execPath, [cli, 'deploy', '--config', fileURLToPath(production), ...process.argv.slice(2)], {
  cwd: fileURLToPath(new URL('../', import.meta.url)),
  stdio: 'inherit',
})
if (result.error) console.error(result.error.message)
process.exitCode = result.status ?? 1
