/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // GEMINI_API_KEY is read server-side only (process.env.GEMINI_API_KEY),
  // never exposed to the client bundle. Do NOT prefix it with NEXT_PUBLIC_.

  // Produces .next/standalone (self-contained server.js + minimal node_modules)
  // so the Electron desktop build can run the Next.js production server
  // without a system Node.js install or the full source tree.
  // Does not affect `next dev`.
  output: "standalone",
};

export default nextConfig;
