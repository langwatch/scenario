import fs from "node:fs";
import nodePath from "node:path";
import { defineConfig } from "vocs";
import { GithubStars } from "./docs/components/GithubStars";
import { LanguageSelectorPortal } from "./docs/components/LanguageSelectorPortal";
import tailwindcss from "@tailwindcss/vite";
import sitemap from "vite-plugin-sitemap";

const baseUrl = process.env.BASE_URL ?? "http://localhost:5173";
const basePath = process.env.BASE_PATH ?? "";

const siteTitle = "Scenario: Agent Testing with Simulation-Based Workflows";
const siteDescription =
  "Test AI agents with simulation-based testing. LLM-powered user simulators validate agent behavior, tool calling, and multi-turn conversations in LangGraph, CrewAI, Pydantic AI.";

const absoluteLogoUrl = `${baseUrl}${basePath}/images/logo.png`;

/** The stage cover art, cropped to the 1200x630 social ratio. */
const coverOgImage = `${baseUrl}${basePath}/images/scenario-og.jpg`;

/**
 * Mintlify's OG renderer, which paints the page title and description onto the
 * brand background. Values are encoded here rather than through the `%title`
 * and `%description` placeholders: vocs substitutes those raw, so any title
 * holding an `&` ends the query string and the card loses the rest of the text.
 */
function generatedOgImage(title: string, description: string) {
  const params = new URLSearchParams({
    division: "Documentation",
    mode: "system",
    title,
    description,
    logoLight: absoluteLogoUrl,
    logoDark: absoluteLogoUrl,
    primaryColor: "#2D1720",
    lightColor: "#EDC790",
    darkColor: "#EDC790",
    w: "1200",
    q: "100",
  });
  return `https://langwatch.mintlify.app/api/og?${params}`;
}

/** Route -> front matter, so each card can carry that page's own title and description. */
function readPageMeta() {
  const root = nodePath.resolve(process.cwd(), "docs/pages");
  const meta = new Map<string, { title?: string; description?: string }>();

  const field = (frontMatter: string, key: string) =>
    new RegExp(`^${key}:[ \\t]*(?:"(.*)"|'(.*)'|(.*))$`, "m")
      .exec(frontMatter)
      ?.slice(1)
      .find(Boolean)
      ?.trim();

  // Some pages are authored with CRLF line endings, so the front matter
  // delimiters have to tolerate the carriage return.
  const frontMatterOf = (source: string) =>
    /^---\r?\n([\s\S]*?)\r?\n---/.exec(source)?.[1] ?? "";

  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = nodePath.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".mdx")) {
        const route =
          "/" +
          nodePath
            .relative(root, full)
            .replace(/\.mdx$/, "")
            .replace(/(^|\/)index$/, "");
        const frontMatter = frontMatterOf(fs.readFileSync(full, "utf-8"));
        meta.set(route.replace(/(.+)\/$/, "$1"), {
          title: field(frontMatter, "title"),
          description: field(frontMatter, "description"),
        });
      }
    }
  };

  walk(root);
  return meta;
}

const pageMeta = readPageMeta();

function ogImageFor(path: string) {
  const route = path.replace(/(.+)\/$/, "$1");
  if (route === "/") return coverOgImage;
  const meta = pageMeta.get(route);
  return generatedOgImage(meta?.title ?? siteTitle, meta?.description ?? siteDescription);
}

export default defineConfig({
  title: siteTitle,
  titleTemplate: "%s – Scenario",
  description: siteDescription,
  baseUrl,
  basePath,
  logoUrl: "/images/logo.png",
  iconUrl: "/favicon.ico",
  // `ogImageUrl` stays unset on purpose: vocs resolves a plain string to
  // undefined (so it emits no og:image at all) and substitutes the template
  // values unencoded. The tags are emitted from `head` below instead.
  head({ path }) {
    const canonicalUrl = `${baseUrl}${path}`;
    const ogImage = ogImageFor(path);

    return (
      <>
        {/* Core SEO */}
        <link rel="canonical" href={canonicalUrl} />
        <meta property="og:url" content={canonicalUrl} />
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content="Scenario" />

        {/* Social card: the cover art on the landing page, a generated one per page elsewhere */}
        <meta property="og:image" content={ogImage} />
        <meta name="twitter:image" content={ogImage} />

        {/* Twitter/Social */}
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:site" content="@langwatchai" />
        <meta name="twitter:creator" content="@langwatchai" />

        {/* Author & Keywords */}
        <meta name="author" content="LangWatch" />
        <meta
          name="keywords"
          content="agent testing, AI agent testing, LLM testing, simulation testing, test AI agents, LangGraph testing, CrewAI testing, Pydantic AI testing, agent framework, agent evaluation"
        />

        {/* Performance */}
        <link rel="dns-prefetch" href="https://www.googletagmanager.com" />

        {/* Mobile optimization */}
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-title" content="Scenario" />

        {/* Structured Data - Homepage */}
        {path === "/" && (
          <script type="application/ld+json">
            {JSON.stringify({
              "@context": "https://schema.org",
              "@type": "SoftwareApplication",
              name: "Scenario",
              applicationCategory: "DeveloperApplication",
              description: "Agent Testing Framework for AI Agents",
              url: baseUrl,
              operatingSystem: ["Python", "TypeScript", "JavaScript"],
              offers: {
                "@type": "Offer",
                price: "0",
                priceCurrency: "USD",
              },
              author: {
                "@type": "Organization",
                name: "LangWatch",
                url: "https://langwatch.ai",
              },
              sameAs: [
                "https://github.com/langwatch/scenario",
                "https://x.com/langwatchai",
                "https://discord.gg/kT4PhDS2gH",
              ],
            })}
          </script>
        )}

        {/* Organization Schema */}
        <script type="application/ld+json">
          {JSON.stringify({
            "@context": "https://schema.org",
            "@type": "Organization",
            name: "LangWatch",
            url: "https://langwatch.ai",
            logo: "https://scenario.langwatch.ai/images/logo.png",
            sameAs: [
              "https://github.com/langwatch/scenario",
              "https://x.com/langwatchai",
              "https://discord.gg/kT4PhDS2gH",
            ],
          })}
        </script>

        {/* WebSite Schema with SearchAction */}
        <script type="application/ld+json">
          {JSON.stringify({
            "@context": "https://schema.org",
            "@type": "WebSite",
            name: "Scenario Documentation",
            url: baseUrl,
            potentialAction: {
              "@type": "SearchAction",
              target: {
                "@type": "EntryPoint",
                urlTemplate: `${baseUrl}/?search={search_term_string}`,
              },
              "query-input": "required name=search_term_string",
            },
          })}
        </script>

        {/* Breadcrumb Schema */}
        {path !== "/" && (
          <script type="application/ld+json">
            {JSON.stringify({
              "@context": "https://schema.org",
              "@type": "BreadcrumbList",
              itemListElement: [
                {
                  "@type": "ListItem",
                  position: 1,
                  name: "Home",
                  item: baseUrl,
                },
                ...path
                  .split("/")
                  .filter(Boolean)
                  .map((segment, index, arr) => ({
                    "@type": "ListItem",
                    position: index + 2,
                    name: segment
                      .replace(/-/g, " ")
                      .replace(/\b\w/g, (l) => l.toUpperCase()),
                    item: `${baseUrl}/${arr.slice(0, index + 1).join("/")}`,
                  })),
              ],
            })}
          </script>
        )}

        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
      </>
    );
  },
  theme: {
    accentColor: {
      light: "#ce2c31",
      dark: "#fc5028",
    },
  },
  editLink: {
    pattern:
      "https://github.com/langwatch/scenario/edit/main/docs/docs/pages/:path",
    text: "Suggest changes to this page",
  },
  socials: [
    {
      icon: "discord",
      link: "https://discord.gg/kT4PhDS2gH",
    },
    {
      icon: "github",
      link: "https://github.com/langwatch/scenario",
    },
    {
      icon: "x",
      link: "https://x.com/langwatchai",
    },
  ],
  sidebar: [
    {
      text: "Introduction",
      items: [
        {
          text: "What is Scenario?",
          link: "/scenario",
        },
        {
          text: "Your First Scenario",
          link: "/introduction/getting-started",
        },
        {
          text: "Simulation-Based Testing",
          link: "/introduction/simulation-based-testing",
        },
        {
          text: "Community & Support",
          link: "/community-support",
        },
      ],
    },
    {
      text: "Visualization",
      items: [
        {
          text: "Simulations Visualizer",
          link: "/visualizations",
        },
      ],
    },
    {
      text: "Scenario Basics",
      items: [
        {
          text: "Concepts",
          link: "/basics/concepts",
        },
        {
          text: "No-Code Scenario",
          link: "/basics/no-code-scenario",
        },
        {
          text: "Writing Scenarios",
          link: "/basics/writing-scenarios",
        },
        {
          text: "Judge Agent",
          link: "/basics/judge-agent",
        },
        {
          text: "User Simulator",
          link: "/basics/user-simulator",
        },
        {
          text: "Scripted Simulations",
          link: "/basics/scripted-simulations",
        },
        {
          text: "Configuration",
          link: "/basics/configuration",
        },
        {
          text: "Test Runner Integration",
          link: "/basics/test-runner-integration",
        },
        {
          text: "CI/CD Integration",
          link: "/basics/ci-cd-integration",
        },
        {
          text: "Cache",
          link: "/basics/cache",
        },
        {
          text: "Debug Mode",
          link: "/basics/debug-mode",
        },
      ],
    },
    {
      text: "Agent Integration",
      items: [
        {
          text: "Integrating Any Agent",
          link: "/agent-integration",
        },
        {
          text: "A2A",
          link: "/agent-integration/a2a",
        },
        {
          text: "Agno",
          link: "/agent-integration/agno",
        },
        {
          text: "CrewAI",
          link: "/agent-integration/crewai",
        },
        {
          text: "Google ADK",
          link: "/agent-integration/google-adk",
        },
        {
          text: "HTTPS Integration",
          link: "/agent-integration/https",
        },
        {
          text: "Inngest AgentKit",
          link: "/agent-integration/agentkit",
        },
        {
          text: "LangGraph",
          link: "/agent-integration/langgraph",
        },
        {
          text: "LiteLLM",
          link: "/agent-integration/litellm",
        },
        {
          text: "Mastra",
          link: "/agent-integration/mastra",
        },
        {
          text: "OpenAI",
          link: "/agent-integration/openai",
        },
        {
          text: "Pydantic AI",
          link: "/agent-integration/pydantic-ai",
        },
        {
          text: "Vercel AI SDK",
          link: "/agent-integration/vercel-ai",
        },
        {
          text: "Claude Code",
          link: "/agent-integration/claude-code",
        },
      ],
    },
    {
      text: "Voice Agents",
      items: [
        {
          text: "Getting Started",
          link: "/voice/getting-started",
        },
        {
          text: "Capability Matrix",
          link: "/voice/capability-matrix",
        },
        {
          text: "Happy Path: ElevenLabs",
          link: "/voice/happy-path-elevenlabs",
        },
        {
          text: "Happy Path: OpenAI Realtime",
          link: "/voice/happy-path-openai-realtime",
        },
        {
          text: "How to choose an adapter",
          link: "/voice/choosing-an-adapter",
          collapsed: true,
          items: [
            {
              text: "Twilio",
              link: "/voice/adapters/twilio",
            },
            {
              text: "OpenAI Realtime",
              link: "/voice/adapters/openai-realtime",
            },
            {
              text: "Pipecat",
              link: "/voice/adapters/pipecat",
            },
            {
              text: "ElevenLabs",
              link: "/voice/adapters/elevenlabs",
            },
            {
              text: "Gemini Live",
              link: "/voice/adapters/gemini-live",
            },
            {
              text: "LiveKit (preview)",
              link: "/voice/adapters/livekit",
            },
            {
              text: "Vapi (preview)",
              link: "/voice/adapters/vapi",
            },
            {
              text: "WebRTC (preview)",
              link: "/voice/adapters/webrtc",
            },
            {
              text: "Composable",
              link: "/voice/adapters/composable",
            },
            {
              text: "WebSocket",
              link: "/voice/adapters/websocket",
            },
          ],
        },
        {
          text: "Recipes",
          link: "/voice/recipes",
          collapsed: true,
          items: [
            {
              text: "Interruptions",
              link: "/voice/recipes/interrupt",
            },
            {
              text: "Existing Audio Files",
              link: "/voice/recipes/existing-audio",
            },
            {
              text: "Calls With Several People",
              link: "/voice/recipes/group-call",
            },
            {
              text: "Multi-Turn Conversations",
              link: "/voice/recipes/multi-turn",
            },
            {
              text: "Audio Effects",
              link: "/voice/recipes/effects",
            },
            {
              text: "Observability",
              link: "/voice/recipes/observability",
            },
          ],
        },
        {
          text: "Troubleshooting",
          link: "/voice/troubleshooting",
        },
      ],
    },
    {
      text: "Advanced",
      items: [
        {
          text: "How Judging Works",
          link: "/advanced/how-judging-works",
        },
        {
          text: "Remote Traces",
          link: "/advanced/remote-traces",
        },
        {
          text: "Evaluators on Scenarios",
          link: "/advanced/evaluators",
        },
        {
          text: "Custom Judge",
          link: "/advanced/custom-judge",
        },
        {
          text: "Custom Clients",
          link: "/advanced/custom-clients",
        },
        {
          text: "Custom Observability",
          link: "/advanced/custom-observability",
        },
        {
          text: "Async-Native Parallelism",
          link: "/advanced/async-native-parallelism",
        },
        {
          text: "Red Teaming",
          items: [
            {
              text: "Quick Start",
              link: "/advanced/red-teaming/quick-start",
            },
            {
              text: "Overview",
              link: "/advanced/red-teaming",
            },
            {
              text: "GOAT Strategy",
              link: "/advanced/red-teaming/goat",
            },
            {
              text: "Reports Dashboard",
              link: "/advanced/red-teaming/report",
            },
          ],
        },
      ],
    },
    {
      text: "Best Practices",
      items: [
        {
          text: "The Agent Testing Pyramid",
          link: "/best-practices/the-agent-testing-pyramid",
        },
        {
          text: "The Vibe-Eval Loop",
          link: "/best-practices/the-vibe-eval-loop",
        },
        {
          text: "Improving Your Agent",
          link: "/best-practices/improving-your-agent",
        },
        {
          text: "Domain-Driven TDD",
          link: "/best-practices/domain-driven-tdd",
        },
      ],
    },
    {
      text: "Examples & Guides",
      items: [
        {
          text: "Tool calling",
          link: "/testing-guides/tool-calling",
        },
        {
          text: "Judge Criteria, Script Assertions and Evaluators",
          link: "/testing-guides/judge-assertions-and-evaluators",
        },
        {
          text: "Fixtures",
          link: "/testing-guides/fixtures",
        },
        {
          text: "Mocks",
          link: "/testing-guides/mocks",
        },
        {
          text: "Blackbox Testing",
          link: "/testing-guides/blackbox-testing",
        },
        {
          text: "Multimodal",
          items: [
            {
              text: "Overview",
              link: "/examples/multimodal/overview",
            },
            {
              text: "Images",
              link: "/examples/multimodal/multimodal-images",
            },
            {
              text: "Files",
              link: "/examples/multimodal/multimodal-files",
            },
          ],
        },
        {
          text: "Testing Remote Agents",
          items: [
            {
              text: "Overview",
              link: "/examples/testing-remote-agents",
            },
            {
              text: "JSON Response",
              link: "/examples/testing-remote-agents/json",
            },
            {
              text: "Streaming",
              link: "/examples/testing-remote-agents/streaming",
            },
            {
              text: "Server-Sent Events (SSE)",
              link: "/examples/testing-remote-agents/sse",
            },
            {
              text: "Stateful (Thread ID)",
              link: "/examples/testing-remote-agents/stateful",
            },
          ],
        },
      ],
    },
    {
      text: "Examples",
      items: [
        {
          text: "SQL Agent",
          link: "/testing-guides/sql-agent",
        },
        {
          text: "Customer Support Agent",
          link: "/testing-guides/customer-support-agent",
        },
      ],
    },
    {
      text: "API Reference",
      items: [
        {
          text: "Python",
          link: `${baseUrl}${basePath}/reference/python/scenario/index.html`,
        },
        {
          text: "TypeScript",
          link: `${baseUrl}${basePath}/reference/javascript/scenario/index.html`,
        },
      ],
    },
  ],
  topNav: [
    {
      element: LanguageSelectorPortal(),
    },
    {
      element: GithubStars({ repo: "langwatch/scenario" }),
    },
  ],
  vite: {
    plugins: [
      tailwindcss(),
      sitemap({
        hostname: baseUrl,
        generateRobotsTxt: false,
        outDir: "docs/dist",
        readable: true,
      }),
    ],
  },
});
