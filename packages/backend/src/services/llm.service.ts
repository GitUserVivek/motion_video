import fs from 'fs';
import {
  getLlama,
  JinjaTemplateChatWrapper,
  LlamaChatSession,
  LlamaJsonSchemaGrammar,
  type ChatWrapper,
  type GbnfJsonSchema,
  type LlamaGrammar,
  type Llama,
  type LlamaModel,
  type LlamaContext,
} from 'node-llama-cpp';
import { config } from '../config.js';
import { resolveModelPath, downloadModel } from './llm.downloader.js';

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmChatOptions {
  temperature?: number;
  top_p?: number;
  num_predict?: number;
  /**
   * Grammar that constrains the generated tokens. A JSON schema is the common
   * case: asking for JSON in the prompt is a request, a grammar is a guarantee,
   * and a truncated or chatty reply cannot happen when the sampler can only emit
   * tokens the grammar allows.
   */
  grammar?: LlamaGrammar;
  /** JSON schema to build a grammar from when `grammar` is not supplied. */
  jsonSchema?: GbnfJsonSchema;
  /** Sampling seed; the same seed and prompt give the same reply. */
  seed?: number;
  /** Generation budget override, e.g. a stage timeout. */
  timeoutMs?: number;
}

/** One reply plus what it cost, so a stage can log tokens and stop reason. */
export interface LlmChatResult {
  text: string;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  /** Why generation stopped: `maxTokens` means the reply was truncated. */
  stopReason: string;
}

/**
 * Detect a reply that carries no actual language.
 *
 * A GPU kernel that does not match the card, or a broken detokenizer, makes the
 * model emit runs of `?`/U+FFFD. That text is long enough to pass every size
 * check and then becomes a one-word "script" full of `????`, so it has to be
 * rejected on content rather than length.
 */
export function looksUndecodable(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  const lettersOrDigits = (trimmed.match(/[\p{L}\p{N}]/gu) ?? []).length;
  return lettersOrDigits < Math.max(1, Math.ceil(trimmed.length * 0.15));
}

/**
 * A chat wrapper that renders the model's own template with reasoning turned
 * off.
 *
 * Qwen3 and its relatives think by default, and `LlamaChatSession.prompt`
 * returns only the visible text: the ` thinking` segment is kept aside. A short
 * generation — the asset judge asks for 120 tokens, the claim rewrite for 1024 —
 * can therefore spend its entire budget inside the reasoning block and come back
 * as an empty string, which looks exactly like a dead model. Every prompt in
 * this project wants the answer, never the deliberation.
 */
function noReasoningWrapper(model: LlamaModel): ChatWrapper | null {
  try {
    // GGUF stores the template as `tokenizer.chat_template`; the typed accessor
    // varies between releases, so read it defensively rather than cast the model.
    const insights = model.fileInsights as
      | { metadata?: { tokenizer?: { chat_template?: unknown } } }
      | undefined;
    const template = insights?.metadata?.tokenizer?.chat_template;
    if (typeof template !== 'string' || !template.trim()) return null;
    return new JinjaTemplateChatWrapper({ template, reasoning: false });
  } catch (err) {
    console.warn(
      '[LLM] Could not disable model reasoning, using the default chat template: ' +
        (err instanceof Error ? err.message : String(err)),
    );
    return null;
  }
}

class LlmService {
  private llama: Llama | null = null;
  private model: LlamaModel | null = null;
  /** Set once the model's template is rendered without its reasoning segment. */
  private chatWrapper: ChatWrapper | null = null;
  private context: LlamaContext | null = null;
  private initialized = false;
  private initializing: Promise<void> | null = null;
  /**
   * A context owns a fixed number of sequences (one by default). Chats are
   * therefore serialized: a second caller waits for the sequence to be
   * released instead of failing with "No sequences left".
   */
  private chatQueue: Promise<unknown> = Promise.resolve();
  /** Compiled per JSON schema, so a retry does not rebuild its grammar. */
  private grammarCache = new WeakMap<object, LlamaGrammar>();
  /**
   * Set once the GPU path has produced undecodable output. The model is then
   * reloaded on CPU and stays there: a broken kernel does not heal, and a
   * correct (slower) reply beats a fast one made of `?`.
   */
  private gpuDisabled = false;

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    if (this.initializing) return this.initializing;

    this.initializing = this._init().catch((err: unknown) => {
      // Allow a later call to retry a failed load instead of caching the error.
      this.initializing = null;
      throw err;
    });
    await this.initializing;
  }

  private async _init(): Promise<void> {
    const modelPath = resolveModelPath();

    if (!fs.existsSync(modelPath) || fs.statSync(modelPath).size === 0) {
      console.log('[LLM] Model not found — downloading...');
      // The progress callback fires for every chunk, so log only when the
      // rounded percentage actually moves; otherwise the backend log is
      // thousands of identical lines and real errors scroll out of view.
      let lastPercent = -1;
      await downloadModel((p) => {
        if (p.percent === lastPercent) return;
        lastPercent = p.percent;
        if (p.percent % 5 === 0 || p.percent === 100) {
          process.stdout.write(`\r[LLM] Downloading: ${p.percent}% (${p.mbps.toFixed(1)} MB/s)`);
          if (p.percent === 100) process.stdout.write('\n');
        }
      });
      process.stdout.write('\n');
    }

    console.log(`[LLM] Loading model from ${modelPath}`);

    // `gpu: false` selects the CPU-only build of llama.cpp, so it must only be
    // used when GPU offloading is explicitly disabled. "auto" resolves to CUDA
    // or Vulkan when the driver is usable and falls back to CPU otherwise.
    const useGpu = !this.gpuDisabled && config.localLlm.gpuLayers !== 0;
    const gpuLayers = useGpu ? config.localLlm.gpuLayers : 0;

    if (config.localLlm.buildFromSource && useGpu) {
      console.log(
        '[LLM] Source build enabled — reusing the cached llama.cpp build if one ' +
          'exists (only a first-time build can take up to an hour)...',
      );
    }
    // llama.cpp turns CUDA graphs on for Volta/Turing (ggml-org/llama.cpp#25749),
    // and on sm_75 cards such as the Tesla T4 the captured graph replays stale
    // buffers: the model loads, offloads every layer, and then emits one filler
    // token per step (a run of `?`). Graphs only speed up decoding, so dropping
    // them costs ~10-15% and restores correct logits. An explicit value from the
    // operator wins.
    if (useGpu && process.env['GGML_CUDA_DISABLE_GRAPHS'] === undefined) {
      process.env['GGML_CUDA_DISABLE_GRAPHS'] = '1';
      console.log(
        '[LLM] CUDA graphs disabled (Turing/sm_75 workaround for garbled output; ' +
          'unset GGML_CUDA_DISABLE_GRAPHS to opt back in)',
      );
    }

    this.llama = await getLlama({
      gpu: useGpu ? 'auto' : false,
      // Prebuilt CUDA binaries can require a newer driver than the machine has;
      // building from source targets the installed toolkit and GPU instead.
      ...(config.localLlm.buildFromSource && useGpu ? { usePrebuiltBinaries: false } : {}),
    });

    const deviceNames = await this.llama.getGpuDeviceNames().catch(() => [] as string[]);
    if (this.llama.gpu) {
      console.log(
        `[LLM] GPU backend: ${this.llama.gpu}${deviceNames.length > 0 ? ` (${deviceNames.join(', ')})` : ''}`,
      );
    } else if (this.gpuDisabled) {
      console.log('[LLM] GPU backend: disabled — running on CPU');
    } else {
      console.log('[LLM] GPU backend: none detected — running on CPU');
    }

    this.model = await this.llama.loadModel({
      modelPath,
      gpuLayers,
    });

    console.log(`[LLM] Offloaded layers: ${this.model.gpuLayers}`);

    this.chatWrapper = noReasoningWrapper(this.model);
    if (this.chatWrapper) {
      console.log('[LLM] Reasoning disabled in the chat template (answers, no  thinking block)');
    }

    this.context = await this.model.createContext({
      contextSize: config.localLlm.contextSize,
    });

    this.initialized = true;
    console.log('[LLM] Model loaded and ready');
  }  async chat(messages: LlmMessage[], options?: LlmChatOptions): Promise<string> {
    return (await this.chatWithMeta(messages, options)).text;
  }

  /**
   * Same serialised chat as `chat()`, plus the reply's cost. Stages need tokens
   * and the stop reason to tell a truncated reply from a finished one.
   */
  async chatWithMeta(
    messages: LlmMessage[],
    options?: LlmChatOptions,
  ): Promise<LlmChatResult> {
    const run = async (): Promise<LlmChatResult> => {
      /** "empty" and "garbage" fail the same check but mean opposite things. */
      const reject = (reply: string): 'empty' | 'garbage' => {
        const kind = reply.trim() ? 'garbage' : 'empty';
        console.warn(
          `[LLM] Reply ${kind === 'empty' ? 'was empty' : 'had no letters or digits'} ` +
            `(${reply.length} chars, start ${JSON.stringify(reply.slice(0, 40))})`,
        );
        return kind;
      };

      const first = await this.runChat(messages, options);
      if (!looksUndecodable(first.text)) return first;
      const kind = reject(first.text);

      // One greedy retry on the same backend first. A single degenerate stop —
      // an immediate EOS, a sampler hiccup — looks exactly like a broken GPU
      // from here, and reloading on CPU costs minutes of every later call, so
      // the cheap explanation is ruled out before the expensive one.
      const retry = await this.runChat(messages, { ...options, temperature: 0.05 });
      if (!looksUndecodable(retry.text)) return retry;
      reject(retry.text);

      // An empty reply is not a broken kernel: the model either stopped at once
      // or spent its whole budget inside a reasoning block, which LlamaChatSession
      // keeps out of the returned text. Reloading on CPU costs minutes per call
      // and cannot fix that, so only genuinely undecodable text — a run of `?` —
      // downgrades the backend.
      if (kind === 'garbage' && this.llama?.gpu && !this.gpuDisabled) {
        await this.reloadOnCpu();
        const cpuReply = await this.runChat(messages, { ...options, temperature: 0.05 });
        if (!looksUndecodable(cpuReply.text)) return cpuReply;
        console.warn('[LLM] CPU reply was also undecodable');
      }

      throw new Error(
        kind === 'empty'
          ? 'LLM returned no visible text: the reply was empty. The model most '
            + 'likely spent the whole token budget on hidden reasoning or stopped '
            + 'at once; retry the call with a larger num_predict.'
          : 'LLM produced undecodable text (no letters or digits in the reply). '
            + 'The model file is probably corrupt or its tokenizer does not match '
            + 'node-llama-cpp; delete it so the downloader fetches it again.',
      );
    };

    const chained = this.chatQueue.then(run, run);
    // Keep the chain alive whether the run succeeds or fails.
    this.chatQueue = chained.then(
      () => undefined,
      () => undefined,
    );
    return chained;
  }

  /** Dispose the CUDA model and reload it with no offloaded layers. */
  private async reloadOnCpu(): Promise<void> {
    if (this.gpuDisabled) return;
    this.gpuDisabled = true;
    console.warn(
      '[LLM] CUDA output was undecodable — reloading the model on CPU. ' +
        'Generation will be slower; set LLM_GPU_LAYERS=0 to skip this probe next start.',
    );
    await this.dispose();
    await this.ensureInitialized();
  }

  private async runChat(
    messages: LlmMessage[],
    options?: LlmChatOptions,
  ): Promise<LlmChatResult> {
    await this.ensureInitialized();

    const context = this.context;
    if (!context) throw new Error('LLM context is not available');

    // Grammar construction compiles a regex, so one per distinct schema object
    // is kept: a stage retry reuses its grammar instead of rebuilding it.
    const grammar = this.resolveGrammar(options);

    // Each chat takes one context sequence and must always give it back —
    // otherwise the second request fails with "No sequences left".
    const sequence = context.getSequence();
    // The pool hands the sequence back with the previous chat's tokens still in
    // its KV cache, and LlamaChatSession does not clear them: without this, the
    // next prompt is evaluated on top of a finished conversation. The model then
    // treats it as a continuation and stops at once, producing an empty reply
    // that looks exactly like a broken GPU.
    await sequence.clearHistory();
    const session = new LlamaChatSession({
      contextSequence: sequence,
      ...(this.chatWrapper ? { chatWrapper: this.chatWrapper } : {}),
    });

    try {
      const systemMsg = messages.find((m) => m.role === 'system')?.content ?? '';
      const userMessages = messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({ ...m }));

      // Prepend system prompt to first user message if present
      if (systemMsg && userMessages[0]) {
        userMessages[0] = {
          ...userMessages[0],
          content: `${systemMsg}\n\n${userMessages[0].content}`,
        };
      }

      // CPU generation is several times slower than the GPU path, so the same
      // 3-minute budget would abort a long reply before it finishes.
      const baseTimeout = options?.timeoutMs ?? config.localLlm.timeoutMs;
      const timeoutMs = this.gpuDisabled ? baseTimeout * 4 : baseTimeout;
      const startedAt = Date.now();
      // Abort the generation itself on timeout, so the sequence is released
      // instead of continuing to generate in the background.
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(new Error(`LLM timed out after ${timeoutMs}ms`)),
        timeoutMs,
      );

      let reply = '';
      let stopReason = 'eogToken';
      const inputBefore = sequence.tokenMeter.usedInputTokens;
      const outputBefore = sequence.tokenMeter.usedOutputTokens;
      try {
        for (let i = 0; i < userMessages.length; i++) {
          const msg = userMessages[i];
          if (!msg) continue;

          if (i < userMessages.length - 1) {
            await session.prompt(msg.content, {
              maxTokens: 10,
              temperature: 0.1,
              signal: controller.signal,
              stopOnAbortSignal: true,
            });
          } else {
            const result = await session.promptWithMeta(msg.content, {
              maxTokens: options?.num_predict ?? config.localLlm.maxTokens,
              temperature: options?.temperature ?? 0.7,
              topP: options?.top_p ?? 0.9,
              ...(options?.seed !== undefined ? { seed: options.seed } : {}),
              ...(grammar ? { grammar } : {}),
              signal: controller.signal,
              stopOnAbortSignal: true,
            });
            reply = result.responseText;
            stopReason = result.stopReason;
          }
        }
      } catch (err) {
        if (controller.signal.aborted) {
          throw new Error(`LLM timed out after ${timeoutMs}ms`);
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }

      return {
        text: reply,
        durationMs: Date.now() - startedAt,
        inputTokens: Math.max(0, sequence.tokenMeter.usedInputTokens - inputBefore),
        outputTokens: Math.max(0, sequence.tokenMeter.usedOutputTokens - outputBefore),
        stopReason,
      };
    } finally {
      // Release the sequence ourselves and await it: the context reclaims the
      // slot through an async lock, so the next queued chat must not race it.
      try {
        session.dispose();
      } finally {
        await sequence.dispose();
      }
    }
  }

  /** Compile (once) the grammar that constrains a structured stage reply. */
  private resolveGrammar(options?: LlmChatOptions): LlamaGrammar | undefined {
    if (options?.grammar) return options.grammar;
    const schema = options?.jsonSchema;
    if (!schema || !this.llama) return undefined;

    const cached = this.grammarCache.get(schema);
    if (cached) return cached;

    const grammar = new LlamaJsonSchemaGrammar(this.llama, schema as never);
    this.grammarCache.set(schema, grammar);
    return grammar;
  }

  isModelAvailable(): boolean {
    try {
      const modelPath = resolveModelPath();
      return fs.existsSync(modelPath) && fs.statSync(modelPath).size > 0;
    } catch {
      return false;
    }
  }

  getModelPath(): string { return resolveModelPath(); }
  getModelName(): string { return config.localLlm.modelName; }

  /**
   * Load the model ahead of the first request. Otherwise the first script
   * generation pays the whole load, which can outlast browser/proxy timeouts.
   */
  async preload(): Promise<void> {
    await this.ensureInitialized();
  }

  async dispose(): Promise<void> {
    if (this.context) await this.context.dispose();
    if (this.model) await this.model.dispose();
    if (this.llama) await this.llama.dispose();
    this.context = null;
    this.chatWrapper = null;
    this.model = null;
    this.llama = null;
    this.initialized = false;
    this.initializing = null;
  }
}

export const llmService = new LlmService();
export { llmService as ollamaService };
