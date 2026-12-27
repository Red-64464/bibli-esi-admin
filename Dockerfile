FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.js ./
COPY src ./src
COPY reminder-worker/subject.mjs ./reminder-worker/subject.mjs
COPY public ./public
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL
ENV VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY
RUN test -n "$VITE_SUPABASE_URL" && test -n "$VITE_SUPABASE_ANON_KEY"
RUN npm run build && chmod -R u=rwX,go=rX dist

RUN node -e "const fs = require('node:fs'); for (const f of fs.readdirSync('dist', { recursive: true })) { if (/\\.(css|js|html|json|svg|traineddata)$/.test(f)) { const p = 'dist/' + f, b = fs.readFileSync(p); if (b.length > 1024) fs.writeFileSync(p + '.gz',require('node:zlib').gzipSync(b, {level: 9})); } }"

FROM nginx:1.30.9-alpine@sha256:f0727776f9401cbf050049551a438f4a5343b007220b14c9432af54a0bb9a849
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
