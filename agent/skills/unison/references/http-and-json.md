# HTTP And JSON

`@unison/http` 16.1.0 and `@unison/json` 1.4.2, as used in `suswa`. Signatures
marked (v) were checked with `find.all`/`view`; the rest worked in suswa code.

## JSON

- (v) `type Json = Array [Json] | Boolean Boolean | Null | Number Text | Text Text | Object [(Text, Json)]`.
  Numbers are unparsed text (`Nat.fromText`), so ids round-trip exactly.
- (v) `Json.fromText : Text ->{Exception} Json`, `Json.toText : Json -> Text`
  (compact, one line, keeps field order). Builders: `Json.object`, `Json.array`,
  `Json.text`, `Json.nat`, `Json.null`.
- For lookup by hand, `List.findMap` over the `Object` fields. Decoders in
  `{Throw Text}` run with `Throw.toEither do ...`.

## Client

- (v) `Http.tryRequest : HttpRequest ->{Http} Either Failure HttpResponse`,
  `Http.run : '{g, Http} a ->{g, IO, Threads} a`. A refused connection is a
  `Left`; a 4xx/5xx is a normal `Right`.
- There is no request timeout. From `{IO, Exception}` code:
  `Threads.run do Threads.timeout (Duration.seconds +300) do Http.run do Http.tryRequest req`.
- Requests: `HttpRequest.get uri`, `HttpRequest.post uri (Body.Body bytes)`,
  `HttpRequest.method.set Method.PUT`, and (v)
  `HttpRequest.setHeader : Text -> [Text] -> HttpRequest -> HttpRequest`.
  Setting `Host` has no effect on a real request.
- Responses: `HttpResponse.Status.code (HttpResponse.status r)`,
  `Body.toBytes (HttpResponse.body r)`, (v) `Headers.getValues : Text -> Headers -> [Text]`
  (name is case-insensitive).
- `URI.parse : Text ->{Exception} URI`. Base has a percent-decoder but no encoder.
- To stream a response, skip `Http.run`; `suswa.model.sse` is a working example.

## Server

- `server.Config.serve` only forks the server, so the caller must block.
  (v) `server.runServer` blocks and raises if the port can't be bound:
  `runServer config (Routes.toFunction routes)`.
- `server.Config.default |> Config.hostName.set (Some (HostName "127.0.0.1")) |> Config.port.set (Port.number 8787)`.
- `runServer` reads the whole body before the handler runs, so a size check in
  the handler doesn't bound memory.
- URI paths drop empty segments: `//app.js` and `/app.js` are the same route.
- Compare secrets with (v) `Bytes.constantTimeEqual : Bytes -> Bytes -> Boolean`.
- Keep routing in a pure `Config -> HttpRequest -> Decision` function: it can be
  tested without a socket.
- In an `io.test`, fork the server with `Threads.fork_` and call it from the same
  `Threads.run` body; it is cancelled when the body returns. Poll a health route
  until it is ready. Free port: `Socket.server (Some (HostName "127.0.0.1")) (Port "0")`,
  `Socket.portNumber`, `Socket.close` (small race).

## Name Clashes

These libraries define `Config`, `Body` and `Request`-like names. Give your own
types distinctive names, or qualify (`use my.ns Config`, constructor
`Config.Config`). A handler type is `abilities.Request {A} a` in a file that
imports another `Request`.
