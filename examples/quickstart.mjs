import { createClient, createFetchTransport } from "wafer-ts";

let calls = 0;

const mockFetch = async (url, init) => {
  calls += 1;
  if (calls === 1) {
    return new Response(
      "<html><script>var arg1 = '0123456789abcdef0123456789abcdef01234567'; acw_sc__v2();</script></html>",
      {
        status: 403,
        headers: {
          "content-type": "text/html",
          "set-cookie": "acw_tc=demo; Path=/",
        },
      },
    );
  }
  const cookie = new Headers(init?.headers).get("cookie") ?? "";
  if (
    !cookie.includes("acw_tc=demo") ||
    !cookie.includes("acw_sc__v2=d2c7186598ab1a508a4f6064e4fa746323ab17c6")
  ) {
    throw new Error(`missing replay cookies for ${url}: ${cookie}`);
  }
  return new Response("solved", {
    status: 200,
    headers: { "content-type": "text/plain" },
  });
};

const client = createClient({
  transport: createFetchTransport(mockFetch),
});

const response = await client.fetch("https://example.com/");
const text = await response.text();
console.log(text, response.status, response.ok, calls);
