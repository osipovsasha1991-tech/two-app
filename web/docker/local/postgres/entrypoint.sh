#!/bin/sh
set -eu

private_dir=/var/lib/postgresql/local-tls
public_dir=/run/postgres-public-ca
mkdir -p "$private_dir" "$public_dir"

if [ ! -s "$private_dir/ca.crt" ] || [ ! -s "$private_dir/server.crt" ] || [ ! -s "$private_dir/server.key" ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
    -keyout "$private_dir/ca.key" -out "$private_dir/ca.crt" \
    -subj "/CN=TWO Local Integration CA" \
    -addext "basicConstraints=critical,CA:TRUE" \
    -addext "keyUsage=critical,keyCertSign,cRLSign"
  openssl req -new -newkey rsa:2048 -nodes \
    -keyout "$private_dir/server.key" -out "$private_dir/server.csr" \
    -subj "/CN=postgres"
  printf 'subjectAltName=DNS:postgres,DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n' > "$private_dir/server.ext"
  openssl x509 -req -in "$private_dir/server.csr" -CA "$private_dir/ca.crt" -CAkey "$private_dir/ca.key" \
    -CAcreateserial -out "$private_dir/server.crt" -days 825 -sha256 -extfile "$private_dir/server.ext"
fi

chown -R postgres:postgres "$private_dir"
chmod 700 "$private_dir"
chmod 600 "$private_dir/ca.key" "$private_dir/server.key"
chmod 644 "$private_dir/ca.crt" "$private_dir/server.crt"
cp "$private_dir/ca.crt" "$public_dir/ca.crt"
chmod 644 "$public_dir/ca.crt"

exec /usr/local/bin/docker-entrypoint.sh "$@"
