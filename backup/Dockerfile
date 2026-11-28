# syntax=docker/dockerfile:1
#
# The backup service image: the PostgreSQL server image, for its client tools
# at exactly the database's version, with the backup scripts baked in.
#   docker build -t corvane-backup:0.1.0 backup

FROM postgres:17.12-alpine3.24@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73
# The dump folder is created here, owned by postgres (uid 70), so the named
# volume mounted over it starts with that owner and the service can write it
# without running as root.
RUN install -d -o postgres -g postgres -m 0700 /backups
COPY --chmod=0555 env.sh backup.sh restore.sh row-counts.sh schedule.sh /opt/backup/
ENV BACKUP_DIR=/backups \
    STATE_DIR=/tmp/backup-state
USER postgres
WORKDIR /backups
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=3 \
  CMD ["sh", "/opt/backup/schedule.sh", "--health"]
STOPSIGNAL SIGTERM
ENTRYPOINT ["sh", "/opt/backup/schedule.sh"]
