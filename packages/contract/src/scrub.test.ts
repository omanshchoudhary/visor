import { describe, expect, it } from "vitest";

import { scrub, scrubAndCut } from "./scrub.ts";

const cases: Array<[string, string]> = [
    [
        "A key -----BEGIN RSA PRIVATE KEY-----abc123-----END RSA PRIVATE KEY----- is private.",
        "A key [redacted] is private.",
    ],
    [
        "Connect with postgres://alice:password123@db.example.test/shop now.",
        "Connect with postgres://[redacted]@db.example.test/shop now.",
    ],
    ["Send Authorization: Basic dXNlcg== before continuing.", "Send Authorization: [redacted]"],
    ["Request Cookie: sid=secret; theme=dark now.", "Request Cookie: [redacted]"],
    ["Response Set-Cookie: sid=secret; HttpOnly now.", "Response Set-Cookie: [redacted]"],
    [
        "The token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig is private.",
        "The token [jwt] is private.",
    ],
    ["The cut token eyJhbGciOiJIUzI1NiJ9 is private.", "The cut token [jwt] is private."],
    ["Use Bearer abc.def_123-xyz in this request.", "Use Bearer [redacted] in this request."],
    [
        `Keys ${"visor_ingest_" + "a".repeat(24)} ${"visor_read_" + "b".repeat(24)} ${"sk_live_" + "c".repeat(24)} ${"sk_test_" + "d".repeat(24)} ${"rk_live_" + "e".repeat(24)} ${"sk-" + "f".repeat(24)} ${"ghp_" + "g".repeat(36)} ${"gho_" + "h".repeat(36)} ${"ghs_" + "i".repeat(36)} ${"github_pat_" + "j".repeat(30)} ${"xoxb-" + "k".repeat(20)} ${"xoxp-" + "l".repeat(20)} AKIA1234567890ABCDEF ${"AIza" + "m".repeat(30)} should be hidden.`,
        "Keys [redacted] [redacted] [redacted] [redacted] [redacted] [redacted] [redacted] [redacted] [redacted] [redacted] [redacted] [redacted] [redacted] [redacted] should be hidden.",
    ],
    ["Use password=hunter2 for access.", "Use password=[redacted] for access."],
    ["Use password: hunter2 for access.", "Use password: [redacted] for access."],
    [`Send "password":"hunter2" now.`, `Send "password":"[redacted]" now.`],
    [`Send password='two words' now.`, `Send password='[redacted]' now.`],
    [`Send \\"password\\":\\"hunter2\\" now.`, `Send \\"password\\":\\"[redacted]\\" now.`],
    [
        "Use DB_PASSWORD=abc and accessToken:xyz and client_secret=top now.",
        "Use DB_PASSWORD=[redacted] and accessToken:[redacted] and client_secret=[redacted] now.",
    ],
    [
        "Set passwd=x, pwd:y, passphrase=z, apiKey=a, api_key=b, api-key=c, private key=d, credential=e and credentials=f.",
        "Set passwd=[redacted], pwd:[redacted], passphrase=[redacted], apiKey=[redacted], api_key=[redacted], api-key=[redacted], private key=[redacted], credential=[redacted] and credentials=[redacted].",
    ],
    [
        "The value tokenCount: 5 stays, while token: x is masked.",
        "The value tokenCount: 5 stays, while token: [redacted] is masked.",
    ],
    ["Contact bob@example.test for help.", "Contact [email] for help."],
    ["A card 4111 1111 1111 1111 is listed.", "A card [card] is listed."],
    ["A card 4111-1111-1111-1111 is listed.", "A card [card] is listed."],
    ["A card 22210000000009 is listed.", "A card [card] is listed."],
    ["A card 4000000000000000006 is listed.", "A card [card] is listed."],
    [
        "The query password=abc&next=ok is private.",
        "The query password=[redacted]&next=ok is private.",
    ],
    [
        "Cannot read properties of undefined (reading 'token')",
        "Cannot read properties of undefined (reading 'token')",
    ],
    ["password is not defined", "password is not defined"],
    ["tokenCount: 5", "tokenCount: 5"],
    ["UUID 550e8400-e29b-41d4-a716-446655440000", "UUID 550e8400-e29b-41d4-a716-446655440000"],
    ["Timestamp 1765432198765", "Timestamp 1765432198765"],
    ["Card-like 4111111111111112", "Card-like 4111111111111112"],
    [
        "node_modules/.pnpm/express@5.0.0-beta.3/index.js",
        "node_modules/.pnpm/express@5.0.0-beta.3/index.js",
    ],
    ["    at run (/home/app/src/index.ts:12:4)", "    at run (/home/app/src/index.ts:12:4)"],
    [
        "Multiple password=abc and bob@example.test and Bearer xyz values.",
        "Multiple password=[redacted] and [email] and Bearer [redacted] values.",
    ],
    [
        `Private line ${"ghp_" + "a".repeat(36)}\nEmail bob@example.test.`,
        "Private line [redacted]\nEmail [email].",
    ],
    [`Unicode λ secret ${"ghp_" + "a".repeat(36)} 🐈.`, "Unicode λ secret [redacted] 🐈."],
    ["mysql://root:hunter2@db/shop", "mysql://[redacted]@db/shop"],
    ["redis://:hunter2@cache:6379", "redis://[redacted]@cache:6379"],
    ["mongodb+srv://u:hunter2@c.example.net/x", "mongodb+srv://[redacted]@c.example.net/x"],
    ["https://bob:hunter2@api.example.com/x", "https://[redacted]@api.example.com/x"],
    ["postgres://u:hun@ter2@db/x", "postgres://[redacted]@db/x"],
    [
        '{"headers":{"Authorization":"Basic dXNlcg==","host":"x"}}',
        '{"headers":{"Authorization":"[redacted]","host":"x"}}',
    ],
    ['{"cookie":"sid=abc123; theme=dark"}', '{"cookie":"[redacted]"}'],
    ["{ authorization: 'Basic dXNlcg==' }", "{ authorization: '[redacted]' }"],
    ['{"set-cookie":["sid=abc123","b=xyz789"]}', '{"set-cookie":["[redacted]","[redacted]"]}'],
    ['{"password":"hun\\"ter2","a":1}', '{"password":"[redacted]","a":1}'],
    ['{"password":"hunter2', '{"password":"[redacted]'],
    ["password='hunter2", "password='[redacted]"],
    ['\\"password\\":\\"x\\",\\"a\\":1', '\\"password\\":\\"[redacted]\\",\\"a\\":1'],
    ["Card 4111111111111111.", "Card [card]."],
    [
        "Error: Missing token:\n    at checkToken (src/auth.ts:10:2)",
        "Error: Missing token:\n    at checkToken (src/auth.ts:10:2)",
    ],
    [
        "Error: Missing Bearer\n    at checkToken (src/auth.ts:10:2)",
        "Error: Missing Bearer\n    at checkToken (src/auth.ts:10:2)",
    ],
    [
        "Error: Missing authorization:\n    at checkToken (src/auth.ts:10:2)",
        "Error: Missing authorization:\n    at checkToken (src/auth.ts:10:2)",
    ],
    ["/home/u/.npm/_npx/express@5.1.0/index.js", "/home/u/.npm/_npx/express@5.1.0/index.js"],
    [
        "node_modules/.pnpm/@prisma+client@7.10.0_prisma@7.10.0_react-dom@19.0.0_react@19.0.0/node_modules/x.js",
        "node_modules/.pnpm/@prisma+client@7.10.0_prisma@7.10.0_react-dom@19.0.0_react@19.0.0/node_modules/x.js",
    ],
    ["express@5.0.0-beta.3", "express@5.0.0-beta.3"],
    ["/users/bob@example.test/orders", "/users/[email]/orders"],
    ["ghp_" + "a".repeat(36) + "_x", "[redacted]_x"],
    ["ghp_" + "a".repeat(36) + "-x", "[redacted]-x"],
];

const reported: Array<[string, string]> = [
    [`{ token: ["abc123", "def456"], a: 1 }`, `{ token: ["[redacted]", "[redacted]"], a: 1 }`],
    [`{"token":["abc123"],"a":1}`, `{"token":["[redacted]"],"a":1}`],
    [`{ password: String("hunter2") }`, "{ password: [redacted] }"],
    [
        "credentials: { user: 'bob', pass: 'hunter2' }",
        "credentials: { user: 'bob', pass: '[redacted]' }",
    ],
    ["cookie=sid=abc123", "cookie=[redacted]"],
    ["authorization=Basic abc123", "authorization=[redacted]"],
    ["secretKey: abc123", "secretKey: [redacted]"],
    ["dbPass: abc123", "dbPass: [redacted]"],
    ["access_key=abc123&x=1", "access_key=[redacted]&x=1"],
    ["Map(1) { 'password' => 'hunter2' }", "Map(1) { 'password' => '[redacted]' }"],
    ["`password`: `hunter2` rejected", "`password`: `[redacted]` rejected"],
    [`key ${"sk_" + "proj_" + "a".repeat(20)} bad`, "key [redacted] bad"],
    [`key ${"AS" + "IA" + "A".repeat(16)} bad`, "key [redacted] bad"],
    [`key ${"npm" + "_" + "a".repeat(36)} bad`, "key [redacted] bad"],
    [`key ${"glp" + "at-" + "a".repeat(20)} bad`, "key [redacted] bad"],
    [`key ${"SG" + "." + "a".repeat(22) + "." + "b".repeat(43)} bad`, "key [redacted] bad"],
    [`x ${"eyJ" + "a".repeat(20_000)}.b.c y`, "x [jwt] y"],
    [`Bearer ${"b".repeat(20_000)} y`, "Bearer [redacted] y"],
    ["npm_config_registry is not set", "npm_config_registry is not set"],
    ["locale sk_SK is unknown", "locale sk_SK is unknown"],
];

describe("scrub", () => {
    it.each(reported)("masks what the truth check found", (input, expected) => {
        const output = scrub(input);

        expect(output).toBe(expected);
        expect(scrub(output)).toBe(output);
    });

    it("drops a secret broken by the first cut of a very long text", () => {
        const long = `${"eyJ" + "a".repeat(7985)} bob@example-company.test and more`;

        expect(scrubAndCut(long, 2000)).toBe("[jwt] ");
        expect(scrubAndCut("m".repeat(100_000), 2000)).toBe("m".repeat(2000));
    });

    it.each(cases)("masks the expected text", (input, expected) => {
        const output = scrub(input);

        expect(output).toBe(expected);
        expect(scrub(output)).toBe(output);
    });

    it("does not leave set-cookie values in JSON arrays", () => {
        const output = scrub('{"set-cookie":["sid=abc123","b=xyz789"]}');

        expect(output).not.toContain("abc123");
        expect(output).not.toContain("xyz789");
    });

    it("does not leave key runs followed by underscores", () => {
        const run = "a".repeat(36);
        const output = scrub("ghp_" + run + "_x");

        expect(output).not.toContain(run);
    });

    it("does not leave a secret split by the final cut", () => {
        const secret = "ghp_" + "a".repeat(36);

        expect(scrubAndCut(`x ${secret}`, 8)).toBe("x [redac");
        expect(scrubAndCut(`xxxx ${secret}`, 8)).not.toContain(secret);
    });

    it("handles hostile long inputs quickly", () => {
        const inputs = [
            "a".repeat(200_000),
            "a@".repeat(200_000),
            "1 ".repeat(200_000),
            "eyJ".repeat(200_000),
            "password=".repeat(200_000),
            'password="'.repeat(200_000),
            "password='x".repeat(200_000),
            'password=\\"'.repeat(200_000),
            "postgres://a:".repeat(200_000),
            "https://a:b@".repeat(200_000),
            '"cookie":"'.repeat(200_000),
            "a.".repeat(200_000),
            "a@a.".repeat(200_000),
            "4 ".repeat(200_000),
            "token:[".repeat(200_000),
            "token:{".repeat(200_000),
            'token:a("'.repeat(200_000),
            "Bearer a ".repeat(200_000),
            "sk-".repeat(200_000),
        ];

        for (const input of inputs) {
            const start = Date.now();
            scrub(input);
            expect(Date.now() - start).toBeLessThan(1000);
        }
    });
});
