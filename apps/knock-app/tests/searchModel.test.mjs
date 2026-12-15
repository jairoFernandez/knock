import test from "node:test";
import assert from "node:assert/strict";
import { markParts, rankItems } from "../.test-dist/src/searchModel.js";

const items = [
  { title: "Crear usuario", detail: "POST {{host}}/users" },
  { title: "Usuarios" },
  { title: "Lista de usuarios", keywords: "#auth" },
  { title: "Conexión VPN" },
];
const titles = (q, limit = 10) => rankItems(items, q, limit).map((i) => i.title);

test("the closest names go first, accents and case aside", () => {
  assert.deepEqual(titles("usuario"), ["Usuarios", "Crear usuario", "Lista de usuarios"]);
  assert.deepEqual(titles("CONEXION"), ["Conexión VPN"]);
  assert.deepEqual(titles("uari"), ["Usuarios", "Crear usuario", "Lista de usuarios"]);
});

test("every word has to be somewhere, in any order", () => {
  assert.deepEqual(titles("usuarios lista"), ["Lista de usuarios"]);
  assert.deepEqual(titles("post users"), ["Crear usuario"]);
  assert.deepEqual(titles("#auth"), ["Lista de usuarios"]);
  assert.deepEqual(titles("usuario vpn"), []);
});

test("without a query they come as they are, up to the limit", () => {
  assert.deepEqual(titles("  ", 2), ["Crear usuario", "Usuarios"]);
  assert.equal(titles("u", 1).length, 1);
});

test("marks the words in the text as written", () => {
  const hits = (text, q) => markParts(text, q).filter((p) => p.hit).map((p) => p.text);
  assert.deepEqual(hits("La Conexión y la conexion", "conexión"), ["Conexión", "conexion"]);
  assert.deepEqual(hits("uno dos tres", "dos uno"), ["uno", "dos"]);
  assert.deepEqual(hits("café solo", "café"), ["café"]);
  assert.deepEqual(hits("a+b (c)", "+b"), ["+b"]);
  assert.equal(markParts("añb 🚀 x", "x").map((p) => p.text).join(""), "añb 🚀 x");
  assert.deepEqual(markParts("abc", ""), [{ text: "abc", hit: false }]);
});
