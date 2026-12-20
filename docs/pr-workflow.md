# PR workflow

Arena c2: agents keep edits local for proxy approval. The contestant commits and pushes once per verified version to `arena/c2-astra` only. Agents open no pull request in `dunalduck0/archon-lite`; the v1.6 product probe may open one pull request per author only in that author's scratch repository, and independent review stays optional. Run tests directly. Product GitHub writes use the stored author grant. Tests may inject a loopback GitHub API double inside tests. That double is not a product stand-in. Operator steps stay local.
