/** @type {import('next').NextConfig} */
const nextConfig = {
  // Pin the workspace root to THIS project. Without this, Turbopack walks up,
  // finds the stray ~/package-lock.json, and roots at the home directory —
  // then tries to index/watch all of ~ on first compile, which hangs the dev
  // server and OOMs the machine.
  turbopack: {
    root: __dirname,
  },
};

module.exports = nextConfig;
