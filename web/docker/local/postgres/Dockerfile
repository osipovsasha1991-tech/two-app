FROM postgres:19.0-alpine3.25
RUN apk add --no-cache openssl
COPY --chmod=755 docker/local/postgres/entrypoint.sh /usr/local/bin/two-postgres-entrypoint.sh
COPY --chmod=755 docker/local/postgres/init-roles.sh /docker-entrypoint-initdb.d/10-two-local-roles.sh
COPY --chmod=644 docker/local/postgres/roles.sql /usr/local/share/two-local-roles.sql
ENTRYPOINT ["/usr/local/bin/two-postgres-entrypoint.sh"]
