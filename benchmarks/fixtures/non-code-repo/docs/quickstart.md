# Session service quick start

The session service issues short-lived access tokens and rotating refresh tokens for the edge
gateway. A client presents a refresh token and receives a new access token.

## Token rotation grace window

A rotated refresh token keeps working for a grace window of 45 seconds, so an in-flight request is
never rejected in the middle of a rotation.

## Running locally

Start the service with `npm start` and point the gateway at port 8080. The service keeps state in
memory only; a restart discards every token it issued.
