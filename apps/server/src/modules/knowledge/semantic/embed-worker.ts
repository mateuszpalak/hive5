/**
 * Worker thread that runs the embedding model (`@huggingface/transformers`, ONNX on CPU), so
 * tokenization and inference never block the server's event loop.
 *
 * Protocol (parent → worker):
 *   { type: 'load' }                       load the model (download into cacheDir on first use)
 *   { type: 'embed', id, texts }           → { type: 'result', id, dims, data } | { type: 'error', id, message }
 * worker → parent:
 *   { type: 'ready', dimensions } | { type: 'load-error', message }
 *
 * Kept free of imports from the rest of the server (it runs in its own isolate).
 */
import { parentPort, workerData } from 'node:worker_threads';

interface WorkerInit {
  model: string;
  cacheDir: string;
  dtype: string;
  allowRemote: boolean;
  /** ONNX intra-op threads (0 = runtime default: all cores) */
  threads: number;
}

type Incoming = { type: 'load' } | { type: 'embed'; id: number; texts: string[] };

interface Tensor {
  dims: number[];
  data: Float32Array;
}
type Extractor = (texts: string[], opts: { pooling: 'mean'; normalize: boolean }) => Promise<Tensor>;

const init = workerData as WorkerInit;
const port = parentPort;
if (!port) throw new Error('embed-worker must run in a worker thread');

let extractor: Promise<Extractor> | null = null;

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function load(): Promise<Extractor> {
  const t = await import('@huggingface/transformers');
  t.env.cacheDir = init.cacheDir;
  t.env.allowRemoteModels = init.allowRemote;
  t.env.allowLocalModels = true;
  const pipe = await t.pipeline('feature-extraction', init.model, {
    dtype: init.dtype as 'q8',
    device: 'cpu',
    ...(init.threads > 0 ? { session_options: { intraOpNumThreads: init.threads, interOpNumThreads: 1 } } : {}),
  });
  // interop: the library types tensor data as any typed array; feature-extraction returns float32
  return pipe as Extractor;
}

function getExtractor(): Promise<Extractor> {
  if (!extractor) {
    extractor = load();
    extractor.catch(() => {
      extractor = null;
    });
  }
  return extractor;
}

port.on('message', (msg: Incoming) => {
  if (msg.type === 'load') {
    getExtractor()
      .then(async (fe) => {
        const probe = await fe(['query: test'], { pooling: 'mean', normalize: true });
        port.postMessage({ type: 'ready', dimensions: probe.dims[probe.dims.length - 1] ?? 0 });
      })
      .catch((err: unknown) => port.postMessage({ type: 'load-error', message: message(err) }));
    return;
  }
  if (msg.type === 'embed') {
    getExtractor()
      .then((fe) => fe(msg.texts, { pooling: 'mean', normalize: true }))
      .then((out) => {
        const data = new Float32Array(out.data);
        port.postMessage({ type: 'result', id: msg.id, dims: out.dims, data }, [data.buffer]);
      })
      .catch((err: unknown) => port.postMessage({ type: 'error', id: msg.id, message: message(err) }));
  }
});
