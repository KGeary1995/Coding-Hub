# Build with an empty context. No repository files or account directories enter the image.
FROM node:22-bookworm
ARG TARGETARCH
RUN npm install -g --no-audit --no-fund @openai/codex@0.172.0 @anthropic-ai/claude-code@2.1.354 && npm cache clean --force
RUN set -eu; case "$TARGETARCH" in \
    arm64) artifact=linux-arm/cli_linux_arm64.tar.gz; digest=285b61051acd1d6ff45caf837e7ec8c967fd19ebaae3f9f497f1e1518d90c7eed0cff59a5d210d59f52488655868e405f4fef4cd3d9c9908cd7288edf75cd474 ;; \
    amd64) artifact=linux-x64/cli_linux_x64.tar.gz; digest=30b9f46b8d3574f6b264ea4599d98ef026e32b46e0bcb1605221d8e2796968adf7ab5e5fafefde73719bca5fc3cc481fdc2716061d0463c76961533e3ebcf2c0 ;; \
    *) exit 1 ;; esac; \
    curl --fail --silent --show-error --retry 3 "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.1-5833254750781440/$artifact" -o /tmp/agy.tar.gz; \
    echo "$digest  /tmp/agy.tar.gz" | sha512sum -c -; \
    tar -xzf /tmp/agy.tar.gz -C /tmp antigravity; install -m 755 /tmp/antigravity /usr/local/bin/agy; rm /tmp/antigravity /tmp/agy.tar.gz
USER node
ENV HOME=/home/node
RUN claude --version && codex --version && agy --version
