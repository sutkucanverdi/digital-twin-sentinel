#!/bin/sh
# Copy the generated secrets where only the broker can read them, hash the
# passwords, then start Mosquitto.
set -e
mkdir -p /tmp/mosq
cp /secrets/broker/passwd /secrets/broker/acl /tmp/mosq/
cp /secrets/certs/ca.crt /secrets/certs/server.crt /secrets/certs/server.key /tmp/mosq/
mosquitto_passwd -U /tmp/mosq/passwd
chown -R mosquitto:mosquitto /tmp/mosq
chmod 0700 /tmp/mosq
chmod 0600 /tmp/mosq/passwd /tmp/mosq/acl /tmp/mosq/server.key
exec mosquitto -c /mosquitto/config/mosquitto.conf
