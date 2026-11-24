# magpie（beta 0.1.3850）在 NAS 上以「gateway + 浏览器 UI」模式运行。
# 它是 Wails 桌面程序，Linux 构建动态链接 webkit2gtk 4.1 —— 即使只跑 gateway 也要这些库。
# 等价启动命令：magpie web --gateway --no-open --addr 0.0.0.0:4425
FROM gitea/runner-images:ubuntu-latest

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libwebkit2gtk-4.1-0 libgtk-3-0 libwayland-client0 libwayland-egl1 \
      libxkbcommon0 ca-certificates tini \
 && rm -rf /var/lib/apt/lists/*

# 数据目录固定为 /magpie/data（magpie 用「可执行文件同级的 data」）
WORKDIR /magpie
COPY magpie /magpie/magpie
RUN chmod 0755 /magpie/magpie

# gateway 与 Web UI 必须分开端口，否则会互相抢 3425
ENV MAGPIE_ADDR=0.0.0.0:3425
EXPOSE 3425 4425

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/magpie/magpie", "web", "--gateway", "--no-open", "--addr", "0.0.0.0:4425"]
