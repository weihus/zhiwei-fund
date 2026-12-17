import { createEastmoneyProviders } from './providers/eastmoney.ts'
import { createSinaEstimateProvider } from './providers/sina.ts'
import { createSyncHandler } from './sync/index.ts'
import type { Background, SyncEnv } from './sync/http.ts'
import { createWorker } from './worker.ts'

const funds = createWorker(createEastmoneyProviders(), { estimateFallbacks: [createSinaEstimateProvider()] })
const sync = createSyncHandler()

export default {
  fetch(request: Request, env: SyncEnv = {}, context?: Background): Promise<Response> {
    return new URL(request.url).pathname.startsWith('/api/sync/') ? sync(request, env, context) : funds.fetch(request)
  },
}
