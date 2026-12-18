FROM node:20-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# Production stage with nginx
FROM nginx:alpine

COPY --from=builder /app/out /usr/share/nginx/html

# The nginx image renders /etc/nginx/templates/*.template with envsubst at start-up,
# so the API upstream can differ between docker-compose and Kubernetes.
ENV BACKEND_URL=http://backend:4000
COPY nginx.conf /etc/nginx/templates/default.conf.template

EXPOSE 3000

CMD ["nginx", "-g", "daemon off;"]
