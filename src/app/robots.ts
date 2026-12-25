import type { MetadataRoute } from "next";
import { jobSitemapPages } from "@/data/db";

const base = "https://www.rolearch.com";

const TRAINING_BOTS = [
  "GPTBot", "ClaudeBot", "anthropic-ai", "CCBot", "Bytespider", "meta-externalagent", "FacebookBot", "Google-Extended", "GoogleOther",
  "GoogleOther-Image", "GoogleOther-Video", "Applebot-Extended", "Amazonbot", "PetalBot", "KeenableBot", "cohere-ai", "Diffbot",
  "ImagesiftBot", "Timpibot", "omgili", "AhrefsBot", "SemrushBot", "MJ12bot", "DotBot", "DataForSeoBot", "BLEXBot",
];
const AI_SEARCH_BOTS = ["meta-webindexer", "OAI-SearchBot", "ChatGPT-User", "PerplexityBot", "Claude-SearchBot", "Claude-User", "ExaSearchBot", "ShapBot"];

export default async function robots(): Promise<MetadataRoute.Robots> {
  const pages = await jobSitemapPages();
  // Job pages (/jobs/{id}) are public for search engines; the search list and member areas aren't.
  const privatePaths = ["/jobs$", "/jobs?", "/jobs/*/apply", "/account", "/u/", "/feed", "/search", "/hire", "/tracker", "/feedback", "/api/", "/signin"];
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow: privatePaths },
      // AI-training and SEO-tool crawlers: no search traffic in return, and each of the ~2M job pages they fetch costs a
      // fresh render on Vercel. They're kept out of the whole site.
      { userAgent: TRAINING_BOTS, disallow: "/" },
      // AI search assistants can send visitors, so they may read the site, but not crawl every job page.
      { userAgent: AI_SEARCH_BOTS, allow: "/", disallow: [...privatePaths, "/jobs/"] },
    ],
    sitemap: [`${base}/sitemap.xml`, ...Array.from({ length: pages }, (_, i) => `${base}/sitemaps/jobs/sitemap/${i}.xml`)],
  };
}
