const app = require("../app");

module.exports = (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const route = url.searchParams.get("path") || "";
  url.searchParams.delete("path");
  req.url = `/api/${route}${url.search}`;
  app(req, res);
};
