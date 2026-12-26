/** @type {import('next').NextConfig} */
const isDevelopment = process.env.NODE_ENV === 'development';
const backendUrl = process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:8000';
const reverbHost = process.env.NEXT_PUBLIC_REVERB_HOST || 'localhost';
const scriptSrc = isDevelopment
    ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
    : "script-src 'self' 'unsafe-inline'";

const cspDirectives = [
    "default-src 'self'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
    "frame-src 'self' blob:",
    "object-src 'none'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${backendUrl}`,
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    `connect-src 'self' ${backendUrl} http://localhost:8000 http://localhost:8001 http://127.0.0.1:8001 ws://${reverbHost}:8080 wss://${reverbHost}:8080 ws://localhost:8080 ws://localhost:8081 ws://127.0.0.1:8081 wss:`,
].join('; ');

const nextConfig = {
    distDir: process.env.NEXT_DIST_DIR || '.next',
    async headers() {
        return [
            {
                source: '/:path*',
                headers: [
                    { key: 'Content-Security-Policy', value: cspDirectives },
                    { key: 'X-Content-Type-Options', value: 'nosniff' },
                    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
                    { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
                ],
            },
        ];
    },
};

module.exports = nextConfig;

