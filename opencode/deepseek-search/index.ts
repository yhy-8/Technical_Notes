import { Plugin } from "@opencode/plugin"

// DeepSeek Search API as an OpenCode websearch provider.
// Docs: https://api-docs.deepseek.com/guides/search/
const SEARCH_URL = "https://api.deepseek.com/v1/tools/search"

export default Plugin.define({
  id: "deepseek.websearch",
  async setup(ctx) {
    const connection = await ctx.integration.connection.active("deepseek")
    const credential = connection ? await ctx.integration.connection.resolve(connection) : undefined
    if (credential?.type !== "key") {
      console.warn("[deepseek.websearch] no DeepSeek key credential; provider not registered")
      return
    }
    const apiKey = credential.key

    await ctx.websearch.transform((editor) => {
      editor.add({
        id: "deepseek",
        name: "DeepSeek Search",
        execute: async ({ query }, { signal }) => {
          const response = await fetch(SEARCH_URL, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ query }),
            signal,
          })
          if (!response.ok) {
            const body = await response.text().catch(() => "")
            throw new Error(`DeepSeek search failed: HTTP ${response.status} ${body.slice(0, 300)}`)
          }
          const data = (await response.json()) as {
            results?: Array<{
              url: string
              title: string
              summary?: string
              snippet?: string
              date?: string | null
            }>
          }
          return (data.results ?? []).map((r) => {
            const published = r.date ? Date.parse(r.date) : NaN
            return {
              url: r.url,
              title: r.title,
              content: r.summary || r.snippet || "",
              time: Number.isFinite(published) ? { published } : {},
            }
          })
        },
      })
      editor.default.set("deepseek")
    })
  },
})
