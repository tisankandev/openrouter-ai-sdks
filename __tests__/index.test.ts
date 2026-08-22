import axios from "axios";
import { Readable } from "stream";
import {
    OpenRouterAI,
    OpenRouterAPIError,
    OpenRouterAuthError,
    OpenRouterRequestError,
} from "../src/index";

// The real axios.create() is replaced with a fake client so tests never
// touch the network. Every test controls what post()/get() resolve or
// reject with.
jest.mock("axios");
const mockedAxios = axios as jest.Mocked<typeof axios>;
const mockHttpClient = {
    post: jest.fn(),
    get: jest.fn(),
};

beforeEach(() => {
    jest.clearAllMocks();
    mockedAxios.create.mockReturnValue(mockHttpClient as any);
    delete process.env.OPENROUTER_API_KEY;
});

// Builds an axios-style error the same way axios itself would, so the
// retry/error-mapping logic under test sees a realistic shape.
function axiosErrorWithStatus(status: number, data: unknown = {}) {
    return { response: { status, data }, message: `Request failed with status code ${status}` };
}

describe("OpenRouterAI construction", () => {
    it("throws OpenRouterAuthError when no api key is passed or in the environment", () => {
        expect(() => new OpenRouterAI({})).toThrow(OpenRouterAuthError);
    });

    it("falls back to process.env.OPENROUTER_API_KEY when apiKey is omitted", () => {
        process.env.OPENROUTER_API_KEY = "env-key";

        new OpenRouterAI({});

        expect(mockedAxios.create).toHaveBeenCalledWith(
            expect.objectContaining({
                headers: expect.objectContaining({ Authorization: "Bearer env-key" }),
            })
        );
    });
});

describe("chat", () => {
    it("sends a chat request and returns the reply text", async () => {
        mockHttpClient.post.mockResolvedValue({
            data: { choices: [{ message: { content: "Hello!" } }] },
        });

        const ai = new OpenRouterAI({ apiKey: "test-api-key" });
        const response = await ai.chat({ messages: [{ role: "user", content: "Hello, AI!" }] });

        expect(response).toBe("Hello!");
        expect(mockHttpClient.post).toHaveBeenCalledWith(
            "/v1/chat/completions",
            expect.objectContaining({ stream: false }),
            {}
        );
    });

    it("streams tokens parsed from OpenRouter's Server-Sent-Events response", async () => {
        const sseBody = [
            'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
            "data: [DONE]\n\n",
        ].join("");
        mockHttpClient.post.mockResolvedValue({
            data: Readable.from([Buffer.from(sseBody)]),
        });

        const ai = new OpenRouterAI({ apiKey: "test-api-key" });
        const result = await ai.chat({ messages: [{ role: "user", content: "Hi" }], stream: true });

        const tokens: string[] = [];
        for await (const token of result as AsyncIterable<string>) {
            tokens.push(token);
        }

        expect(tokens.join("")).toBe("Hello");
        expect(mockHttpClient.post).toHaveBeenCalledWith(
            "/v1/chat/completions",
            expect.objectContaining({ stream: true }),
            { responseType: "stream" }
        );
    });
});

describe("listModels", () => {
    it("returns the model list from GET /v1/models", async () => {
        mockHttpClient.get.mockResolvedValue({
            data: { data: [{ id: "openai/gpt-4-turbo", name: "GPT-4 Turbo" }] },
        });

        const ai = new OpenRouterAI({ apiKey: "test-api-key" });
        const models = await ai.listModels();

        expect(models).toEqual([{ id: "openai/gpt-4-turbo", name: "GPT-4 Turbo" }]);
        expect(mockHttpClient.get).toHaveBeenCalledWith("/v1/models");
    });
});

describe("retry with backoff", () => {
    it("retries a 429 and succeeds on the next attempt", async () => {
        mockHttpClient.post
            .mockRejectedValueOnce(axiosErrorWithStatus(429))
            .mockResolvedValueOnce({ data: { choices: [{ message: { content: "ok" } }] } });

        const ai = new OpenRouterAI({ apiKey: "test-api-key", retryDelayMs: 1 });
        const response = await ai.chat({ messages: [{ role: "user", content: "hi" }] });

        expect(response).toBe("ok");
        expect(mockHttpClient.post).toHaveBeenCalledTimes(2);
    });

    it("retries a 503 up to maxRetries then throws OpenRouterAPIError", async () => {
        mockHttpClient.post.mockRejectedValue(axiosErrorWithStatus(503, { error: "unavailable" }));

        const ai = new OpenRouterAI({ apiKey: "test-api-key", retryDelayMs: 1, maxRetries: 2 });

        await expect(ai.chat({ messages: [{ role: "user", content: "hi" }] })).rejects.toThrow(
            OpenRouterAPIError
        );
        // 1 initial attempt + 2 retries = 3 calls.
        expect(mockHttpClient.post).toHaveBeenCalledTimes(3);
    });

    it("does not retry a non-retryable status like 400", async () => {
        mockHttpClient.post.mockRejectedValue(axiosErrorWithStatus(400, { error: "bad request" }));

        const ai = new OpenRouterAI({ apiKey: "test-api-key", retryDelayMs: 1 });

        await expect(ai.chat({ messages: [{ role: "user", content: "hi" }] })).rejects.toThrow(
            OpenRouterAPIError
        );
        expect(mockHttpClient.post).toHaveBeenCalledTimes(1);
    });
});

describe("error mapping", () => {
    it("wraps a network failure (no response) as OpenRouterRequestError", async () => {
        mockHttpClient.post.mockRejectedValue({ message: "Network Error" });

        const ai = new OpenRouterAI({ apiKey: "test-api-key" });

        await expect(ai.chat({ messages: [{ role: "user", content: "hi" }] })).rejects.toThrow(
            OpenRouterRequestError
        );
    });

    it("exposes the real status and body on OpenRouterAPIError", async () => {
        mockHttpClient.post.mockRejectedValue(axiosErrorWithStatus(400, { error: "bad request" }));

        const ai = new OpenRouterAI({ apiKey: "test-api-key" });

        try {
            await ai.chat({ messages: [{ role: "user", content: "hi" }] });
            throw new Error("expected chat() to throw");
        } catch (error) {
            expect(error).toBeInstanceOf(OpenRouterAPIError);
            expect((error as OpenRouterAPIError).status).toBe(400);
            expect((error as OpenRouterAPIError).data).toEqual({ error: "bad request" });
        }
    });
});
