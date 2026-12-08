import type { Database } from "bun:sqlite";

type CategoryRule = {
  category_id: number;
  kind: "domain" | "suffix" | "pattern";
  value: string;
};

export function ruleMatches(rule: Pick<CategoryRule, "kind" | "value">, domain: string): boolean {
  const value = rule.value.trim().toLowerCase();
  switch (rule.kind) {
    case "domain":
      return domain === value;
    case "suffix": {
      const suffix = value.replace(/^\*?\./, "");
      return domain === suffix || domain.endsWith(`.${suffix}`);
    }
    case "pattern": {
      const re = new RegExp(
        `^${value.replace(/[.+^${}()|[\]\\?]/g, "\\$&").replace(/\*/g, ".*")}$`,
      );
      return re.test(domain);
    }
  }
}

function rules(db: Database, userId: number) {
  return db
    .query<CategoryRule, [number]>(
      "SELECT category_id, kind, value FROM category_rules WHERE user_id = ? ORDER BY priority DESC, id",
    )
    .all(userId);
}

/** Assigns a rule category to a domain that has no category yet; manual assignments always win. */
export function categorizeDomain(db: Database, userId: number, domainId: number) {
  const mapped = db
    .query("SELECT 1 FROM domain_categories WHERE user_id = ? AND domain_id = ?")
    .get(userId, domainId);
  if (mapped) return;
  const domain = db
    .query<{ name: string }, [number]>("SELECT name FROM domains WHERE id = ?")
    .get(domainId);
  if (!domain) return;
  const match = rules(db, userId).find((r) => ruleMatches(r, domain.name));
  if (match) {
    db.query(
      "INSERT INTO domain_categories (user_id, domain_id, category_id, source) VALUES (?, ?, ?, 'rule')",
    ).run(userId, domainId, match.category_id);
  }
}

/** Re-evaluates rule-based assignments for every domain the user has visited. */
export function recategorize(db: Database, userId: number) {
  db.transaction(() => {
    db.query("DELETE FROM domain_categories WHERE user_id = ? AND source = 'rule'").run(userId);
    const domains = db
      .query<{ id: number }, [number]>(
        "SELECT DISTINCT h.domain_id AS id FROM visits v JOIN hosts h ON h.id = v.host_id WHERE v.user_id = ?",
      )
      .all(userId);
    for (const d of domains) categorizeDomain(db, userId, d.id);
  })();
}
