import { describe, expect, it } from "vitest";
import { ddlToMermaid, parseDdl, stripComments } from "./ddl";

const MYSQL = `
-- 쇼핑몰 스키마 (MySQL 8)
CREATE TABLE \`users\` (
  \`id\` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  \`email\` VARCHAR(255) NOT NULL,
  \`created_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`uq_users_email\` (\`email\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='회원; 기본 정보';

CREATE TABLE orders (
  id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT NOT NULL,
  total DECIMAL(10,2) NOT NULL DEFAULT 0.00 CHECK (total >= 0),
  status ENUM('paid','shipped') NOT NULL,
  PRIMARY KEY (id),
  KEY idx_orders_user (user_id),
  CONSTRAINT fk_orders_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB;

# 주석 줄도 건너뛴다
INSERT INTO users (email) VALUES ('a@example.com');
CREATE INDEX idx_x ON orders (status);
`;

const POSTGRES = `
CREATE TABLE public.users (
  id SERIAL PRIMARY KEY,
  "display name" TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE "public"."profiles" (
  user_id INTEGER PRIMARY KEY REFERENCES public.users (id),
  bio TEXT
);

CREATE TABLE order_items (
  order_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (order_id, product_id)
);

CREATE TABLE orders (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id)
);

ALTER TABLE ONLY order_items
  ADD CONSTRAINT order_items_order_fk FOREIGN KEY (order_id) REFERENCES orders(id);
`;

describe("stripComments", () => {
  it("keeps quoted text that looks like a comment", () => {
    expect(stripComments("SELECT '--x' -- tail\n/* block */ 1")).toBe("SELECT '--x'  \n  1");
  });
});

describe("parseDdl — MySQL", () => {
  const m = parseDdl(MYSQL);

  it("reads backtick names, inline auto increment and table-level keys", () => {
    const users = m.tables.find((t) => t.name === "users")!;
    expect(users.columns.map((c) => c.name)).toEqual(["id", "email", "created_at"]);
    expect(users.columns.find((c) => c.name === "id")).toMatchObject({ pk: true, unique: false });
    expect(users.columns.find((c) => c.name === "email")).toMatchObject({
      unique: true,
      pk: false,
    });
  });

  it("keeps parenthesised type arguments and skips CHECK, KEY and table options", () => {
    const orders = m.tables.find((t) => t.name === "orders")!;
    expect(orders.columns.map((c) => c.name)).toEqual(["id", "user_id", "total", "status"]);
    expect(orders.columns.find((c) => c.name === "total")!.type).toBe("DECIMAL(10,2)");
    expect(orders.columns.find((c) => c.name === "status")!.type).toBe("ENUM('paid','shipped')");
  });

  it("builds the FK relation from a named table-level constraint", () => {
    expect(m.relations).toEqual([
      {
        from: { name: "orders" },
        fromColumns: ["user_id"],
        to: { name: "users" },
        toColumns: ["id"],
        oneToOne: false,
      },
    ]);
    expect(m.tables.find((t) => t.name === "orders")!.columns[1]!.fk).toBe(true);
  });

  it("does not count ignored statements as skipped", () => {
    expect(m.skipped).toBe(0);
  });
});

describe("parseDdl — PostgreSQL", () => {
  const p = parseDdl(POSTGRES);

  it("reads schema-qualified and quoted names and keeps the schema", () => {
    const users = p.tables.find((t) => t.name === "users")!;
    expect(users.schema).toBe("public");
    expect(users.columns[1]!.name).toBe("display name");
    expect(p.tables.find((t) => t.name === "profiles")!.schema).toBe("public");
  });

  it("marks a composite primary key on every key column and keeps the FK non one-to-one", () => {
    const items = p.tables.find((t) => t.name === "order_items")!;
    expect(items.columns.filter((c) => c.pk).map((c) => c.name)).toEqual([
      "order_id",
      "product_id",
    ]);
    const rel = p.relations.find((r) => r.from.name === "order_items")!;
    expect(rel.oneToOne).toBe(false);
  });

  it("detects one-to-one when the FK column is the whole primary key", () => {
    const rel = p.relations.find((r) => r.from.name === "profiles")!;
    expect(rel).toMatchObject({ fromColumns: ["user_id"], toColumns: ["id"], oneToOne: true });
  });

  it("applies ALTER TABLE ... ADD CONSTRAINT FOREIGN KEY written after the tables", () => {
    const rel = p.relations.find((r) => r.from.name === "order_items" && r.to.name === "orders");
    expect(rel).toMatchObject({ fromColumns: ["order_id"], toColumns: ["id"] });
    expect(p.skipped).toBe(0);
  });
});

describe("parseDdl — partial and broken input", () => {
  it("reads the good statements and counts the broken ones", () => {
    const model = parseDdl(`
CREATE TABLE ok_one (id INT PRIMARY KEY);
CREATE TABLE broken (id INT PRIMARY KEY, name VARCHAR(20
CREATE TABLE ok_two (id INT, note TEXT);
ALTER TABLE ok_two ADD COLUMN extra INT;
this is not sql at all;
`);
    expect(model.tables.map((t) => t.name)).toEqual(["ok_one", "ok_two"]);
    expect(model.skipped).toBe(3);
  });

  it("returns no tables when there is no CREATE TABLE", () => {
    const model = parseDdl("SELECT * FROM users;\nINSERT INTO users VALUES (1);");
    expect(model.tables).toEqual([]);
    expect(model.skipped).toBe(0);
  });

  it("keeps a semicolon inside a string default from splitting the statement", () => {
    const model = parseDdl("CREATE TABLE t (id INT, sep VARCHAR(5) DEFAULT 'a;b' NOT NULL);");
    expect(model.tables[0]!.columns.map((c) => c.name)).toEqual(["id", "sep"]);
    expect(model.skipped).toBe(0);
  });
});

describe("ddlToMermaid", () => {
  it("writes entity blocks with sanitized types and keys, and one relation line", () => {
    const text = ddlToMermaid(parseDdl(MYSQL));
    expect(text.split("\n")[0]).toBe("erDiagram");
    expect(text).toContain('"users" {');
    expect(text).toContain("    BIGINT_UNSIGNED id PK");
    expect(text).toContain("    VARCHAR(255) email UK");
    expect(text).toContain("    DECIMAL(10,2) total");
    expect(text).toContain('"users" ||--o{ "orders" : "user_id"');
  });

  it("keeps parentheses and commas in type arguments and drops quotes", () => {
    const text = ddlToMermaid(parseDdl(MYSQL));
    expect(text).toContain("    ENUM(paid,shipped) status");
  });

  it("draws a one-to-one line when the FK is unique", () => {
    const text = ddlToMermaid(
      parseDdl(
        "CREATE TABLE a (id INT PRIMARY KEY);\nCREATE TABLE b (a_id INT UNIQUE REFERENCES a (id));",
      ),
    );
    expect(text).toContain('"a" ||--o| "b" : "a_id"');
  });

  it("keeps Korean entity names and replaces Korean attribute names with safe ones", () => {
    const text = ddlToMermaid(parseDdl('CREATE TABLE "메모" ("제목" TEXT, "1st" INT);'));
    expect(text).toContain('"메모" {');
    expect(text).toContain("    TEXT col1");
    expect(text).toContain("    INT c_1st");
  });

  it("qualifies table names only when two schemas share a name", () => {
    const text = ddlToMermaid(
      parseDdl("CREATE TABLE a.log (id INT);\nCREATE TABLE b.log (id INT);"),
    );
    expect(text).toContain('"a.log" {');
    expect(text).toContain('"b.log" {');
  });
});

describe("parseDdl — 표 이름 대소문자 (선언 철자로 맞춘다)", () => {
  it("REFERENCES users 는 CREATE TABLE Users 와 같은 개체다 (phantom 없음)", () => {
    const model = parseDdl(
      "CREATE TABLE Users (id INT PRIMARY KEY);\nCREATE TABLE posts (id INT PRIMARY KEY, user_id INT REFERENCES users(id));",
    );
    expect(model.relations).toHaveLength(1);
    expect(model.relations[0]!.to.name).toBe("Users");
    const mermaid = ddlToMermaid(model);
    expect(mermaid).toMatch(/"Users" \|\|--o\{ "?posts"? /);
    expect(mermaid).not.toMatch(/\busers\b/);
  });
});
