FROM node:24.19.0-alpine@sha256:d32cdf619f63fe0471182d08996dd516c6275bb5fd31ae06e55a570bd9e1ad43 AS runtime-src

RUN mkdir -p /rootfs/usr/local/bin /rootfs/lib /rootfs/usr/lib /rootfs/etc /rootfs/app /rootfs/data /rootfs/run \
    && cp /usr/local/bin/node /rootfs/usr/local/bin/node \
    && cp -a /lib/ld-musl-*.so.1 /rootfs/lib/ \
    && cp -a /usr/lib/libstdc++.so.6* /rootfs/usr/lib/ \
    && cp -a /usr/lib/libgcc_s.so.1 /rootfs/usr/lib/ \
    && printf 'node:x:1000:1000:node:/app:/sbin/nologin\n' > /rootfs/etc/passwd \
    && printf 'node:x:1000:\n' > /rootfs/etc/group

FROM scratch

COPY --from=runtime-src /rootfs /

WORKDIR /app

COPY --chown=0:1000 --chmod=0440 package.json index.js ./

USER 1000:1000

HEALTHCHECK --interval=10s --timeout=2s --start-period=5s --retries=3 \
  CMD ["/usr/local/bin/node", "-e", "const fs=require('node:fs');const c=fs.constants;const p=process.env.TASKS_FILE_PATH||'/data/tasks.json';const hb=process.env.HEARTBEAT_FILE_PATH;if(hb){const ts=Number(fs.readFileSync(hb,'utf8').trim());if(!Number.isFinite(ts)||Date.now()-ts>15000)process.exit(1);}const fd=fs.openSync(p,c.O_RDONLY|(c.O_NONBLOCK||0)|(c.O_NOFOLLOW||0));try{if(!fs.fstatSync(fd).isFile())process.exit(1);}finally{fs.closeSync(fd);}"]

ENTRYPOINT []

CMD ["/usr/local/bin/node", "index.js"]
