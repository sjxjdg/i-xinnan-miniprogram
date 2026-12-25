// SQL 构建器（MySQL 8.0）：全部走参数化占位符 ?；表名/列名必须命中 policies.js 白名单，杜绝拼接注入
const { getColumns } = require('./policies');
const { HttpError } = require('./errors');

const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const ALLOWED_OPS = ['eq', 'neq', 'in', 'gt', 'gte', 'lt', 'lte', 'is'];
const MAX_LIMIT = 2000;

const tbl = (t) => '`' + t + '`';
const col = (c) => '`' + c + '`';

function assertTable(table) {
    if (typeof table !== 'string' || !getColumns(table)) {
        throw new HttpError(404, 'TABLE_NOT_FOUND', '数据表不存在: ' + String(table));
    }
    return table;
}

function assertColumn(table, column) {
    const cols = getColumns(table);
    if (!cols) throw new HttpError(404, 'TABLE_NOT_FOUND', '数据表不存在: ' + table);
    if (typeof column !== 'string' || !IDENT_RE.test(column) || cols.indexOf(column) < 0) {
        throw new HttpError(400, 'BAD_COLUMN', '非法字段: ' + String(column));
    }
    return column;
}

// 'a,b' | '*' | '' -> ['a','b'] ；返回 null 表示全部列
function parseColumns(table, columns) {
    if (columns == null || columns === '' || columns === '*') return null;
    if (typeof columns !== 'string') {
        throw new HttpError(400, 'BAD_COLUMN', 'select 必须是逗号分隔的字段字符串');
    }
    const list = columns.split(',').map(s => s.trim()).filter(Boolean);
    if (list.length === 0) return null;
    for (const c of list) assertColumn(table, c);
    return list;
}

function quoteCols(list) {
    if (!list) return '*';
    return list.map(col).join(', ');
}

// 单个条件 -> SQL 片段（值走占位符）
function buildOneCondition(table, f, params) {
    if (!f || typeof f !== 'object') throw new HttpError(400, 'BAD_FILTER', '过滤条件格式错误');
    if (Array.isArray(f.or)) {
        if (f.or.length === 0) throw new HttpError(400, 'BAD_FILTER', 'or 组不能为空');
        return '(' + f.or.map(cond => buildOneCondition(table, cond, params)).join(' OR ') + ')';
    }
    const c = assertColumn(table, f.column);
    const op = f.op || 'eq';
    if (ALLOWED_OPS.indexOf(op) < 0) throw new HttpError(400, 'BAD_OP', '不支持的比较符: ' + op);
    const qcol = col(c);
    if (op === 'is') {
        if (f.value === null) return qcol + ' IS NULL';
        if (f.value === true) return qcol + ' IS TRUE';
        if (f.value === false) return qcol + ' IS FALSE';
        throw new HttpError(400, 'BAD_VALUE', 'is 只接受 null/true/false');
    }
    if (op === 'in') {
        if (!Array.isArray(f.value)) throw new HttpError(400, 'BAD_VALUE', 'in 需要数组');
        if (f.value.length === 0) return 'FALSE';
        const marks = f.value.map(v => { params.push(normalizeValue(v)); return '?'; });
        return qcol + ' IN (' + marks.join(', ') + ')';
    }
    params.push(normalizeValue(f.value));
    if (op === 'eq') return qcol + ' = ?';
    if (op === 'neq') return qcol + ' <> ?';
    if (op === 'gt') return qcol + ' > ?';
    if (op === 'gte') return qcol + ' >= ?';
    if (op === 'lt') return qcol + ' < ?';
    if (op === 'lte') return qcol + ' <= ?';
    throw new HttpError(400, 'BAD_OP', '不支持的比较符: ' + op);
}

function buildWhere(table, filters, params) {
    if (!filters || filters.length === 0) return '';
    const parts = filters.map(f => buildOneCondition(table, f, params));
    return ' WHERE ' + parts.join(' AND ');
}

function buildOrderBy(table, orders) {
    if (!orders || orders.length === 0) return '';
    const parts = [];
    for (const o of orders) {
        if (!o || !o.column) continue;
        const c = assertColumn(table, o.column);
        const dir = o.ascending === false ? 'DESC' : 'ASC';
        parts.push(col(c) + ' ' + dir);
    }
    return parts.length ? ' ORDER BY ' + parts.join(', ') : '';
}

function clampLimit(limit) {
    const n = Number(limit);
    if (!Number.isFinite(n) || n <= 0) return 1000;
    return Math.min(Math.floor(n), MAX_LIMIT);
}

function buildSelect(table, opts) {
    assertTable(table);
    const columns = parseColumns(table, opts.columns);
    const params = [];
    const where = buildWhere(table, opts.filters, params);
    const order = buildOrderBy(table, opts.orders);
    const limit = ' LIMIT ' + clampLimit(opts.limit);
    const sql = 'SELECT ' + quoteCols(columns) + ' FROM ' + tbl(table) + where + order + limit;
    return { sql, params };
}

// 按主键集合取行（update/delete 前预检、insert 后回读）；cols=null 表示全部列
// MySQL 无 ANY()，改为 IN (?,?,...)
function buildSelectByPk(table, pkCol, ids, cols) {
    assertTable(table);
    assertColumn(table, pkCol);
    const list = Array.isArray(ids) ? ids : [ids];
    if (list.length === 0) return { sql: 'SELECT ' + quoteCols(cols) + ' FROM ' + tbl(table) + ' WHERE FALSE', params: [] };
    const marks = list.map(() => '?').join(', ');
    const sql = 'SELECT ' + quoteCols(cols) + ' FROM ' + tbl(table) + ' WHERE ' + col(pkCol) + ' IN (' + marks + ')';
    return { sql, params: list.slice() };
}

// 多行插入：列取并集，某行缺列写 DEFAULT（MySQL 8.0 支持 VALUES 中的 DEFAULT 关键字）
function buildInsert(table, rows) {
    assertTable(table);
    if (!Array.isArray(rows) || rows.length === 0) throw new HttpError(400, 'BAD_BODY', 'insert 需要对象或非空数组');
    const cols = getColumns(table);
    const union = [];
    const seen = new Set();
    for (const row of rows) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw new HttpError(400, 'BAD_BODY', 'insert 的每一行必须是对象');
        for (const k of Object.keys(row)) {
            if (seen.has(k)) continue;
            if (cols.indexOf(k) < 0) throw new HttpError(400, 'BAD_COLUMN', '非法字段: ' + k);
            seen.add(k);
            union.push(k);
        }
    }
    if (union.length === 0) throw new HttpError(400, 'BAD_BODY', 'insert 数据为空');
    const params = [];
    const tuples = rows.map(row => {
        const vals = union.map(c => {
            if (!(c in row) || row[c] === undefined) return 'DEFAULT';
            params.push(normalizeValue(row[c]));
            return '?';
        });
        return '(' + vals.join(', ') + ')';
    });
    const colSql = union.map(col).join(', ');
    const sql = 'INSERT INTO ' + tbl(table) + ' (' + colSql + ') VALUES ' + tuples.join(', ');
    return { sql, params, columns: union };
}

function buildUpdateByPk(table, pkCol, ids, patch) {
    assertTable(table);
    assertColumn(table, pkCol);
    const keys = Object.keys(patch);
    if (keys.length === 0) throw new HttpError(400, 'EMPTY_PATCH', '没有可更新的字段');
    for (const k of keys) assertColumn(table, k);
    const params = [];
    const sets = keys.map(k => {
        params.push(normalizeValue(patch[k]));
        return col(k) + ' = ?';
    });
    const list = Array.isArray(ids) ? ids : [ids];
    for (const id of list) params.push(id);
    const marks = list.length ? list.map(() => '?').join(', ') : 'NULL';
    const sql = 'UPDATE ' + tbl(table) + ' SET ' + sets.join(', ') + ' WHERE ' + col(pkCol) + ' IN (' + marks + ')';
    return { sql, params };
}

function buildDeleteByPk(table, pkCol, ids) {
    assertTable(table);
    assertColumn(table, pkCol);
    const list = Array.isArray(ids) ? ids : [ids];
    const marks = list.length ? list.map(() => '?').join(', ') : 'NULL';
    const sql = 'DELETE FROM ' + tbl(table) + ' WHERE ' + col(pkCol) + ' IN (' + marks + ')';
    return { sql, params: list.slice() };
}

// JS 值 -> MySQL 可接受的参数：对象/数组转 JSON 字符串；undefined -> null；布尔 -> 1/0
function normalizeValue(v) {
    if (v === undefined) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (v !== null && typeof v === 'object' && !(v instanceof Date)) {
        return JSON.stringify(v);
    }
    return v;
}

module.exports = {
    HttpError,
    assertTable,
    parseColumns,
    quoteCols,
    buildWhere,
    buildOrderBy,
    buildSelect,
    buildSelectByPk,
    buildInsert,
    buildUpdateByPk,
    buildDeleteByPk,
    clampLimit,
    assertColumn,
    normalizeValue,
};
