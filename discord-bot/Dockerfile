FROM public.ecr.aws/docker/library/node:22-alpine

WORKDIR /app

COPY package.json ./
COPY src ./src

USER node

ENV NODE_ENV=production
CMD ["node", "--max-old-space-size=48", "src/index.js"]
