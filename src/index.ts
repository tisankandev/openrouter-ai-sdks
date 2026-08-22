import axios, { AxiosError, AxiosInstance } from "axios";

// ---- Public types -----------------------------------------------------

interface OpenRouterAIOptions {
    /** OpenRouter API key. Falls back to process.env.OPENROUTER_API_KEY. */
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    /** How many times to retry a 429 / 5xx response. Default 3. */
    maxRetries?: number;
    /** Base delay in ms before the first retry; doubles each attempt. Default 500. */
    retryDelayMs?: number;
}

interface ChatMessage {
    role: "user" | "assistant" | "system";
    content: string;
}

interface ChatRequest {
    model?: string;
    messages: ChatMessage[];
    stream?: boolean;
}

interface OpenRouterModel {
    id: string;
    name: string;
    context_length?: number;
    pricing?: { prompt?: string; completion?: string };
}

// ---- Typed errors -------------------------------------------------------
// Callers can catch a single OpenRouterError, or check `instanceof` on a
// specific subclass when they need to branch on what went wrong.

class OpenRouterError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "OpenRouterError";
    }
}

// No API key was passed in options and none was found in the environment.
class OpenRouterAuthError extends OpenRouterError {
    constructor(message: string) {
        super(message);
        this.name = "OpenRouterAuthError";
    }
}

// OpenRouter responded with an error status. Carries the real status code
// and response body instead of the stringified "[object Object]" the old
// error message produced.
class OpenRouterAPIError extends OpenRouterError {
    status: number;
    data: unknown;

    constructor(message: string, status: number, data: unknown) {
        super(message);
        this.name = "OpenRouterAPIError";
        this.status = status;
        this.data = data;
    }
}

// The request never reached OpenRouter (network failure, DNS, timeout) or
// request setup itself failed.
class OpenRouterRequestError extends OpenRouterError {
    constructor(message: string) {
        super(message);
        this.name = "OpenRouterRequestError";
    }
}

// ---- Internal constants --------------------------------------------------

const DEFAULT_MODEL = "gpt-4-turbo";
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_DELAY_MS = 500;
const RETRYABLE_STATUS_CODES = [429, 500, 502, 503, 504];

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

class OpenRouterAI {
    private apiKey: string;
    private baseUrl: string;
    private defaultModel: string;
    private maxRetries: number;
    private retryDelayMs: number;
    private httpClient: AxiosInstance;

    constructor(options: OpenRouterAIOptions = {}) {
        // The API key comes from the config object the caller passes, or
        // from process.env if it is already set there. This package never
        // reads a .env file itself — that is the application's job.
        const apiKey = options.apiKey || process.env.OPENROUTER_API_KEY;
        if (!apiKey) {
            throw new OpenRouterAuthError(
                "OpenRouter API key is required. Pass { apiKey } to the constructor or set OPENROUTER_API_KEY."
            );
        }

        this.apiKey = apiKey;
        this.baseUrl = options.baseUrl || "https://openrouter.ai/api";
        this.defaultModel = options.model || DEFAULT_MODEL;
        this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
        this.retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;

        this.httpClient = axios.create({
            baseURL: this.baseUrl,
            headers: {
                Authorization: `Bearer ${this.apiKey}`,
                "Content-Type": "application/json",
            },
        });
    }

    // Sends a chat completion request. Returns the full reply as a string,
    // or an async iterable of text chunks when request.stream is true.
    async chat(request: ChatRequest): Promise<string | AsyncIterable<string>> {
        const model = request.model || this.defaultModel;

        if (request.stream) {
            const response = await this.postWithRetry(
                "/v1/chat/completions",
                { model, messages: request.messages, stream: true },
                { responseType: "stream" }
            );
            return this.parseEventStream(response.data);
        }

        const response = await this.postWithRetry("/v1/chat/completions", {
            model,
            messages: request.messages,
            stream: false,
        });
        return response.data.choices[0].message.content;
    }

    // Lists the models available on OpenRouter. Useful for validating a
    // model id up front or building a model picker.
    async listModels(): Promise<OpenRouterModel[]> {
        const response = await this.getWithRetry("/v1/models");
        return response.data.data;
    }

    // OpenRouter streams Server-Sent-Events: lines that look like
    // "data: {...}", ending with "data: [DONE]". This reads the raw byte
    // stream, buffers partial lines, and yields each token as it arrives.
    private async *parseEventStream(stream: AsyncIterable<Buffer>): AsyncGenerator<string> {
        let buffer = "";

        for await (const chunk of stream) {
            buffer += chunk.toString("utf8");
            const lines = buffer.split("\n");
            buffer = lines.pop() || "";

            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed.startsWith("data:")) continue;

                const payload = trimmed.slice("data:".length).trim();
                if (payload === "[DONE]") return;

                const parsed = JSON.parse(payload);
                const delta = parsed.choices?.[0]?.delta?.content;
                if (delta) yield delta;
            }
        }
    }

    private postWithRetry(path: string, body: unknown, config: Record<string, unknown> = {}): Promise<any> {
        return this.requestWithRetry(() => this.httpClient.post(path, body, config));
    }

    private getWithRetry(path: string): Promise<any> {
        return this.requestWithRetry(() => this.httpClient.get(path));
    }

    // Retries on 429 (rate limited) and 5xx (server error) with exponential
    // backoff. Any other failure is thrown immediately as a typed error.
    private async requestWithRetry(sendRequest: () => Promise<any>): Promise<any> {
        let attempt = 0;

        while (true) {
            try {
                return await sendRequest();
            } catch (error) {
                const axiosError = error as AxiosError;
                const status = axiosError.response?.status;
                const canRetry =
                    status !== undefined && RETRYABLE_STATUS_CODES.includes(status) && attempt < this.maxRetries;

                if (!canRetry) {
                    throw this.toOpenRouterError(axiosError);
                }

                await sleep(this.retryDelayMs * 2 ** attempt);
                attempt += 1;
            }
        }
    }

    private toOpenRouterError(error: AxiosError): OpenRouterError {
        if (error.response) {
            const status = error.response.status;
            return new OpenRouterAPIError(`OpenRouter API error (${status})`, status, error.response.data);
        }
        return new OpenRouterRequestError(`OpenRouter request failed: ${error.message}`);
    }
}

export {
    OpenRouterAI,
    OpenRouterAIOptions,
    ChatRequest,
    ChatMessage,
    OpenRouterModel,
    OpenRouterError,
    OpenRouterAuthError,
    OpenRouterAPIError,
    OpenRouterRequestError,
};
