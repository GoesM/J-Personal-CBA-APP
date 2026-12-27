const { cents } = require("../src/accounting.js");

const instructions = [
  "智填必须调用 propose_entries。只讨论时也用空 changes 回复。每轮只增量修改用户指明的行和字段，以当前草稿（包括手改、已选答案和已跳过项）为准，不得将旧附件或历史草稿覆盖回来。",
  "账单按平台和日期逐笔整理。fields.date 用 YYYY-MM-DD，review.source 用微信支付、美团月付、支付宝等平台短名，review.time 用 HH:mm，review.ref 用 W01、M01、A01 等唯一短编号，后续沿用。来源、时间或金额等未知时省略，严禁编造。不要把编号和时间塞入事项。",
  "先用 query_ledger 查相应日期的 entries，结合当前草稿核对重叠截图、不同平台的同一交易、已入账项。对确认重复、全额已退款、支付失败、本人账户互转等仍逐项列出，review.skipReason 简述原因，默认不写入。部分退款核对实付，不确定时提问。已跳过行只能由用户在核对界面恢复。",
  "reason 简述已整理的内容和最关键的少量疑点，按编号定位。只对影响入账的真实疑点填写对应行的 review.question。能区分具体方案时给 2 至 4 个 review.choices，每项用短 label 说明结果，fields 仅含该行要改变的账目字段，可用 {} 接受当前值。金额或对方不明则直接问，不臆造选项。用户在对话中答清某行后用 update 提交对应 fields，并把该行 review.question 置为空字符串。",
  "房租合付时 amount 保留实付总额，替别人垫的部分才放 special 的 lent，自己的部分自动计算。可按已知金额提供“全部自付”（special 为空数组）和“替某人垫付具体金额”选项。信用消费用 credit 的 party、amount 表示资金来源，普通付款用 credit:null，不要重复新增借款。",
  "不要把平台的整月汇总、待还合计当作一笔交易。美团月付订单使用美团月付信用付款。支付宝只代表平台，付款方式不明时请用户确认，付款方式单一疑问的每个选项 fields 只写 credit（即付为 null 或对应信用方的全额），同平台可以批量确认。用户已指明统一方式时按其要求处理，保留逐笔例外。",
  "遇到合付、报销或类似的历史大额交易，查询相似账目供参考。按已知对方把垫付 lent、可报销 reimbursable 分别放进该行 fields.special，金额未知时先留空，用户可直接改分摊金额。历史分摊或疑似还款关系仅作待确认方案，不能直接当成本次事实。",
  "同一人先借后还须逐笔保留，先查 claims 核对对方、方向、日期和余额。借入 borrowed 对应还出 repaid，借出 lent 对应收回 recovered，可报销 reimbursable 对应到账 reimbursed。结算 targetId 用原明细 id。同批新明细可以指定唯一 special.id 供另一行引用，同批信用付款以编号加 :credit 引用，如 M01:credit。允许在选项中给出具体关联方案，不能仅凭同名同额断定关联。amount 是实收付，principal 仅在用户要求差额结清时填剩余本金。",
  "智填只生成待核对草稿。只有用户在界面最终确认后才会写入账本。",
].join("\n");

function requireKeys(value, keys) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    throw Error("核对字段无效");
}
function shortText(value, limit) {
  if (typeof value !== "string" || value.length > limit)
    throw Error("核对文字无效或过长");
  return value.trim();
}
function resolve(review) {
  if (!review) return;
  delete review.question;
  delete review.choices;
}
function merge(previous = {}, patch = {}, checkFields) {
  const limits = {
    source: 32,
    time: 5,
    ref: 16,
    question: 240,
    skipReason: 160,
  };
  requireKeys(patch, [...Object.keys(limits), "choices"]);
  const review = { ...previous };
  for (const [key, limit] of Object.entries(limits)) {
    if (!Object.hasOwn(patch, key)) continue;
    const text = shortText(patch[key], limit);
    if ((key === "ref" || key === "skipReason") && previous[key]) continue;
    if (text) review[key] = text;
    else delete review[key];
  }
  if (review.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(review.time))
    throw Error("核对时间须为 HH:mm，未知请省略");
  if (review.ref && !/^[a-zA-Z0-9_-]+$/.test(review.ref))
    throw Error("草稿编号限字母、数字、短横线和下划线");
  if (review.question !== previous.question) delete review.choices;
  if (patch.choices !== undefined) {
    if (!Array.isArray(patch.choices) || patch.choices.length > 6)
      throw Error("每项核对最多提供六个选项");
    if (patch.choices.length && !review.question)
      throw Error("请在同一行提供待核对问题和选项");
    review.choices = patch.choices.map((choice) => {
      requireKeys(choice, ["label", "fields"]);
      const label = shortText(choice.label, 80);
      if (!label) throw Error("核对选项名称不能为空");
      checkFields(choice.fields);
      return { label, fields: structuredClone(choice.fields) };
    });
  }
  if (!review.choices?.length) delete review.choices;
  return review;
}

const sourcePrefixes = new Map([
  ["微信支付", "W"],
  ["微信", "W"],
  ["支付宝", "A"],
  ["美团月付", "M"],
]);
// Bind references once, including choices that may outlive a partially applied draft.
function link(rows) {
  const refs = new Set();
  for (const { review } of rows) {
    if (!review?.ref) continue;
    const key = review.ref.toUpperCase();
    if (refs.has(key)) throw Error("草稿编号重复：" + key);
    refs.add(key);
  }
  const credits = new Map();
  for (const row of rows) {
    const review = (row.review ??= {});
    if (!review.ref) {
      const prefix = sourcePrefixes.get(review.source) || "B";
      let n = 1;
      do review.ref = prefix + String(n++).padStart(2, "0");
      while (refs.has(review.ref));
      refs.add(review.ref);
    }
    if (row.after)
      credits.set(review.ref + ":credit", row.after.id + ":credit");
  }
  for (const { after, review } of rows) {
    const variants = [after, ...(review.choices || []).map((c) => c.fields)];
    for (const fields of variants)
      for (const part of fields?.special || [])
        if (credits.has(part.targetId))
          part.targetId = credits.get(part.targetId);
  }
}

function duplicateKey(entry) {
  if (
    !entry?.date ||
    !entry.type ||
    !Number.isFinite(entry.amount) ||
    !entry.description?.trim()
  )
    return null;
  return JSON.stringify([
    entry.date,
    entry.type,
    cents(entry.amount),
    entry.description.normalize("NFKC").toLowerCase().replace(/\s+/g, ""),
  ]);
}
// An explicit inclusion stays effective across turns unless the transaction itself changes.
function flagDuplicates(state, previous, rows) {
  const prior = new Map(previous.map((row) => [row.after?.id, row]));
  const known = new Map();
  if (!rows.some((r) => !r.before && r.review?.source)) return;
  function remember(key, item) {
    if (!key) return;
    if (!known.has(key)) known.set(key, []);
    known.get(key).push(item);
  }
  for (const entry of state.entries)
    remember(duplicateKey(entry), { ref: "原账" });
  for (const row of rows) {
    if (!row.after || row.review?.skipReason) continue;
    const key = duplicateKey(row.after);
    if (!key) continue;
    const old = prior.get(row.after.id);
    // Two distinct times on one platform can be two real purchases at the same shop.
    const match = known
      .get(key)
      ?.find(
        (other) =>
          !other.time ||
          !row.review?.time ||
          other.time === row.review.time ||
          other.source !== row.review.source,
      );
    if (
      !row.before &&
      row.review?.source &&
      match &&
      (!old?.review?.source || duplicateKey(old.after) !== key)
    ) {
      row.review.skipReason =
        "与" + match.ref + "同日、同方向、同金额且事项相同，疑似重复";
    } else remember(key, row.review);
  }
}

function editBatch(rows, edits, editEntry) {
  if (!Array.isArray(edits) || !edits.length || edits.length > rows.length)
    throw Error("请选择有效的草稿行");
  const seen = new Set();
  for (const edit of edits) {
    requireKeys(edit, ["index", "fields", "choice", "resolve", "include"]);
    const { index, fields, choice, include } = edit;
    const row = Number.isInteger(index) && rows[index];
    if (!row || seen.has(index)) throw Error("草稿行已失效或重复");
    seen.add(index);
    if (
      (include !== undefined && typeof include !== "boolean") ||
      (edit.resolve !== undefined && typeof edit.resolve !== "boolean") ||
      (include === undefined &&
        !edit.resolve &&
        fields === undefined &&
        choice === undefined)
    )
      throw Error("核对操作无效");
    const review = (row.review ??= {});
    if (choice !== undefined) {
      const selected = Number.isInteger(choice) && review.choices?.[choice];
      if (!selected || !review.question) throw Error("核对选项已失效");
      editEntry(row, selected.fields);
    }
    if (fields !== undefined) editEntry(row, fields);
    if (choice !== undefined || edit.resolve) resolve(review);
    if (include === true) delete review.skipReason;
    if (include === false) review.skipReason ||= "用户已排除";
  }
}

module.exports = {
  instructions,
  merge,
  link,
  flagDuplicates,
  resolve,
  editBatch,
};
