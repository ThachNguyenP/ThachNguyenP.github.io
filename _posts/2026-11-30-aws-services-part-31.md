---
layout: post
title:  "254. AWS cho backend developer (Bài 31: ElastiCache với Valkey: cache cho API, lưu session)."
date:   2026-11-30 13:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, ElastiCache, Valkey, Redis, Cache, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 31
---
Ba bài vừa qua làm cho database của todo API bền hơn và co giãn được. Nhưng mỗi lần ai đó mở trang todo, app vẫn mở một kết nối tới database và chạy cùng một câu `SELECT`, dù danh sách hầu như không đổi giữa hai lần đọc. Database đắt, và không cần trả lời cùng một câu hỏi hàng nghìn lần.

Bài này đặt một lớp **cache** trong bộ nhớ giữa app và database bằng **Amazon ElastiCache**, engine **Valkey**. Ta đi qua form tạo cache trên console (và cái bẫy của Easy create), tạo một cache hai node bằng Terraform, thêm cache-aside vào todo API bằng một client nhỏ viết bằng thư viện chuẩn, rồi đo: request nhanh hơn bao nhiêu, session được lưu thế nào, và khi cache failover thì app có lỗi không.

> **Trong bài này**
> - **Bạn sẽ làm được:** chọn giữa Valkey, Redis OSS và Memcached, giữa Serverless và node-based; hiểu shard, primary, replica, cluster mode; tạo cache Valkey Multi-AZ có TLS bằng Terraform; viết cache-aside cho một API; đo hiệu quả của cache; lưu session có TTL; thử failover của cache.
> - **Thời gian:** khoảng 1,5 giờ, trong đó tạo cache khoảng 11 phút, mỗi lần instance refresh của app khoảng 5 tới 7 phút, xoá cache khoảng 10 phút.
> - **Chi phí:** hai node `cache.t4g.micro` 0,0384 USD mỗi giờ (0,0192 USD mỗi node). Cộng cluster Aurora của Bài 30 (để ở mức tối thiểu 0,5 ACU trong bài này), ALB và hai máy app, cả lab khoảng 0,35 USD mỗi giờ. Cuối bài, mọi tài nguyên tốn tiền đều được xoá.
> - **Cần có:** các stack `infra/network`, `infra/asg`, `infra/web`, `infra/db` sau Bài 30 (app ghi vào cluster endpoint, đọc từ reader endpoint của Aurora), script `db-forward.sh` của Bài 28 (bài này thêm tham số cổng đích cho nó).
> - **Đề thi SAA-C03:** thuộc D3 (hiệu năng) và D2 (khả năng phục hồi). Đề hay hỏi: khi nào dùng ElastiCache, Valkey/Redis OSS khác Memcached ở đâu, cache-aside và write-through, lưu session cho app nhiều máy, cluster mode.

> **Thuật ngữ trong bài**
> - **Cache hit / miss**: dữ liệu cần đọc có sẵn trong cache (hit) hay không (miss).
> - **TTL** (time to live): thời gian một key tồn tại trước khi tự bị xoá.
> - **Cache-aside** (lazy loading): app đọc cache trước, miss thì đọc database rồi ghi vào cache.
> - **Shard** (node group): một primary và các replica của nó, cùng giữ một phần (hoặc toàn bộ) dữ liệu.
> - **Primary / replica**: node nhận lệnh ghi, và các node chép từ nó, phục vụ đọc và thay nó khi lỗi.
> - **Cluster mode**: chia dữ liệu ra nhiều shard theo 16.384 slot.
> - **Eviction**: Valkey tự xoá bớt key khi đầy bộ nhớ, theo một chính sách (eviction policy).
> - **RESP**: giao thức mà Valkey và Redis dùng để nhận lệnh và trả kết quả.

#### 1. Cache đặt ở đâu, và khi nào nên có

Mỗi lần trang todo mở ra, API chạy một câu `SELECT` trên database (cluster Aurora của Bài 30). Với vài người dùng thì không sao. Khi có hàng nghìn người cùng mở trang, database phải trả lời cùng một câu hỏi hàng nghìn lần mỗi giây, trong khi câu trả lời gần như không đổi. Cách quen thuộc là đặt một **cache** trong bộ nhớ ở giữa: lần đầu hỏi database rồi cất kết quả vào cache, những lần sau lấy từ cache, nhanh hơn nhiều và không tốn sức của database.

Trên VPS, bạn sẽ cài Redis ngay trên máy app. Cách này không hợp với Auto Scaling Group: mỗi máy có một cache riêng, máy mới bắt đầu với cache rỗng, và khi một máy ghi dữ liệu mới, cache trên các máy khác không biết. Cache cần nằm ở **một chỗ chung** cho mọi máy app, giống như database.

**Amazon ElastiCache** là dịch vụ chạy sẵn cache trong bộ nhớ cho bạn, với ba engine: **Valkey**, **Redis OSS** và **Memcached**. Valkey là bản mã nguồn mở tách ra từ Redis năm 2024, dùng cùng giao thức và cùng lệnh, nên mọi thư viện Redis đều dùng được với nó. Console của ElastiCache đánh dấu Valkey là lựa chọn khuyến nghị, và giá của nó thấp hơn Redis OSS: rẻ hơn 20% với node-based và 33% với Serverless, theo chính ghi chú trên form. Series dùng Valkey.

| Engine | Kiểu dữ liệu | Lưu xuống đĩa, sao chép | Dùng khi |
|---|---|---|---|
| **Valkey** / **Redis OSS** | Chuỗi, hash, list, set, sorted set, stream... | Có snapshot, có replica, có Multi-AZ tự failover | Hầu hết trường hợp: cache, session, bảng xếp hạng, hàng đợi nhẹ |
| **Memcached** | Chỉ chuỗi key-value | Không | Cache đơn giản, nhiều luồng, chấp nhận mất hết dữ liệu khi node khởi động lại |

##### 1.1. Serverless hay node-based

ElastiCache có hai cách tạo cache:

- **Serverless**: bạn không chọn cỡ máy. ElastiCache tự tăng giảm bộ nhớ và sức xử lý theo tải, luôn chạy trên nhiều AZ, luôn mã hoá đường truyền (TLS). Tính tiền theo GB dữ liệu đang lưu mỗi giờ và theo số **ECPU** (đơn vị xử lý) đã dùng, với mức tối thiểu 100 MB dữ liệu cho Valkey.
- **Node-based** (trước đây gọi là *designed your own cache*): bạn chọn node type (ví dụ `cache.t4g.micro`), số shard, số replica. Rẻ và dễ đoán chi phí khi tải ổn định, nhưng phải tự tính cỡ và tự đổi khi tải thay đổi.

Bài này đi qua form của cả hai trên console, rồi tạo một cache **node-based** gồm hai node `cache.t4g.micro` bằng Terraform: node-based cho thấy rõ các khái niệm đề thi hay hỏi (primary, replica, shard, Multi-AZ), và hai node `cache.t4g.micro` chỉ tốn khoảng 0,04 USD mỗi giờ.

##### 1.2. Hai cách dùng cache: cache-aside và write-through

Cache chỉ có ích khi app biết lúc nào đọc cache và lúc nào cập nhật nó. Hai cách phổ biến nhất (đề thi hỏi đúng hai cái tên này) là:

| Cách | Đọc | Ghi | Ưu điểm | Nhược điểm |
|---|---|---|---|---|
| **Cache-aside** (lazy loading) | Hỏi cache trước. Không có (*miss*) thì hỏi database rồi cất vào cache kèm TTL | Ghi database, rồi **xoá** key trong cache | Chỉ cache những gì thật sự được đọc; cache hỏng thì app vẫn chạy, chỉ chậm hơn | Lần đọc đầu luôn chậm; dữ liệu có thể cũ tới hết TTL nếu có ai ghi thẳng vào database |
| **Write-through** | Luôn hỏi cache | Ghi database **và** ghi cache cùng lúc | Dữ liệu trong cache luôn mới | Cache chứa cả những thứ không ai đọc; mỗi lần ghi chậm hơn |

Trong thực tế hai cách thường đi cùng nhau, và luôn có **TTL** để dữ liệu lỗi hay cũ không nằm mãi trong cache. Todo API sẽ dùng cache-aside cho `GET /api/todos`, xoá key khi có todo mới, và TTL 30 giây.

#### 2. Form tạo cache trên console

Vào **ElastiCache**, **Caches**, **Create cache**, chọn **Valkey**. Phần này đi qua những lựa chọn quan trọng nhất; cache của lab được tạo bằng Terraform ở mục 3.

##### 2.1. Engine và cách triển khai

![Engine: Valkey - recommended (đang chọn), Memcached, Redis OSS. Deployment option: Serverless (đang chọn), Node-based cluster. Creation method: New cache, Restore from backup]({{ site.baseurl }}/assets/images/post_254/console-01-engine-deployment.jpg)

Với **Serverless**, form gần như chỉ hỏi tên, VPC, subnet và Security Group; mọi thứ khác ElastiCache tự lo. Phần còn lại của mục này nói về **Node-based cluster**, vì ở đó mỗi lựa chọn ứng với một khái niệm cần hiểu.

##### 2.2. Easy create: cẩn thận với mặc định

Chọn **Node-based cluster**, mục **Creation method** có ba lựa chọn, và **Easy create** được chọn sẵn với cấu hình **Production**:

![Creation method: Easy create (đang chọn), Cluster cache, Restore from backup. Configuration: Production cache.r8g.xlarge 29.68 GiB memory (đang chọn), Dev/Test cache.r8g.large 14.18 GiB, Demo cache.t4g.micro 0.5 GiB]({{ site.baseurl }}/assets/images/post_254/console-02-easy-create.jpg)

Bảng **View default settings** ngay dưới form cho biết Easy create với Production sẽ tạo gì: cluster mode bật, **3 shard**, **2 replica** mỗi shard, node `cache.r8g.xlarge`, Multi-AZ và auto-failover bật, mã hoá cả đường truyền lẫn dữ liệu lưu trữ, sao lưu 1 ngày. Tức là **chín node** `cache.r8g.xlarge`, đủ cho một hệ thống lớn, và một hoá đơn tương xứng. Với lab, cấu hình **Demo** (`cache.t4g.micro`) là đủ.

##### 2.3. Cluster cache: cluster mode

Chọn **Cluster cache** để tự đặt mọi tham số. Lựa chọn đầu tiên là **Cluster mode**:

![Cluster mode: Enabled (đang chọn), cluster mode enables replication across multiple shards for enhanced scalability and availability; Disabled, the Valkey cluster will have a single shard (node group) with one primary node and up to 5 read replica. Enabling cluster mode supports partitioning your data across up to 500 node groups]({{ site.baseurl }}/assets/images/post_254/console-03-cluster-mode.jpg)

Đây là khái niệm quan trọng nhất của ElastiCache node-based:

- Một **shard** (node group) gồm một **primary** nhận mọi lệnh ghi và tối đa 5 **replica** chép từ primary. Replica phục vụ lệnh đọc và thay primary khi lỗi.
- **Cluster mode disabled**: chỉ có một shard. Toàn bộ dữ liệu phải vừa bộ nhớ của một node; muốn thêm chỗ thì đổi sang node lớn hơn (scale up). App kết nối tới **primary endpoint** để ghi và **reader endpoint** để đọc.
- **Cluster mode enabled**: dữ liệu được chia ra nhiều shard (tới 500) theo 16.384 **slot**; mỗi key thuộc một slot, mỗi shard giữ một phần các slot. Muốn thêm chỗ thì thêm shard (scale out). App phải dùng thư viện hỗ trợ cluster, kết nối tới một **configuration endpoint**, và một số lệnh làm việc trên nhiều key chỉ chạy được khi các key nằm cùng slot.

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Cluster mode** | Một shard hay nhiều shard | Disabled | Bật khi dữ liệu vượt bộ nhớ của một node lớn, hoặc một primary không đủ sức ghi |
| **Multi-AZ** | Đặt replica ở AZ khác và cho phép failover sang đó | Bật | Tắt chỉ khi chấp nhận mất cache lúc AZ hỏng |
| **Auto-failover** | Replica tự thành primary khi primary lỗi | Bật | Luôn bật khi có replica |
| **Engine version** | Phiên bản Valkey | 9.1 | Theo thư viện client của app |
| **Node type** | Cỡ node, quyết định bộ nhớ | `cache.t4g.micro` (0,5 GiB) | Theo lượng dữ liệu cần cache, cộng chỗ dư cho bộ nhớ đệm của engine |
| **Number of shards** | Số shard (chỉ khi cluster mode bật) | 1 | Theo lượng dữ liệu và lượng ghi |
| **Replicas per shard** | Số replica mỗi shard, 0 tới 5 | 1 | Thêm khi cần nhiều sức đọc hơn |
| **Data durability** | Ghi log giao dịch Multi-AZ để không mất dữ liệu khi node lỗi; form ghi là mặc định tắt với Valkey 9 | Mặc định (tắt) | Khi dùng Valkey làm nơi lưu dữ liệu chính chứ không chỉ cache |
| **Encryption in transit** | TLS giữa client và cache | Bật | Luôn bật; client phải hỗ trợ TLS |

Phần **Connectivity** (subnet group, Security Group) giống RDS: cache chỉ nằm trong subnet private và chỉ nhận cổng 6379 từ Security Group của máy app.

#### 3. Tạo cache bằng Terraform

Cache có vòng đời riêng, không gắn với database, nên tôi đặt nó trong một stack mới, `infra/cache`. `providers.tf` giống các stack trước; `versions.tf` chỉ cần provider `aws`. Hai biến trong `variables.tf`:

```hcl
variable "node_type" {
  description = "Cỡ node của ElastiCache"
  type        = string
  default     = "cache.t4g.micro"
}

variable "nodes" {
  description = "Số node: 1 primary, còn lại là replica (cluster mode tắt, tối đa 6)"
  type        = number
  default     = 2
}
```

`main.tf`:

```hcl
data "aws_vpc" "main" {
  tags = { Name = "todo-vpc" }
}

data "aws_subnets" "private" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.main.id]
  }
  tags = { Name = "todo-private-*" }
}

data "aws_security_group" "app" {
  name   = "todo-asg-app-sg"
  vpc_id = data.aws_vpc.main.id
}

# ---------- Mạng: cache nằm trong subnet private, chỉ máy app nối được ----------
resource "aws_elasticache_subnet_group" "todo" {
  name        = "todo-cache"
  description = "Private subnets for the todo cache"
  subnet_ids  = data.aws_subnets.private.ids
}

resource "aws_security_group" "cache" {
  name        = "todo-cache-sg"
  description = "Valkey 6379 from the todo app"
  vpc_id      = data.aws_vpc.main.id
  tags        = { Name = "todo-cache-sg" }
}

resource "aws_vpc_security_group_ingress_rule" "cache_from_app" {
  security_group_id            = aws_security_group.cache.id
  ip_protocol                  = "tcp"
  from_port                    = 6379
  to_port                      = 6379
  referenced_security_group_id = data.aws_security_group.app.id
}

# ---------- Valkey: một shard, một primary và một replica ở AZ khác ----------
resource "aws_elasticache_replication_group" "todo" {
  replication_group_id = "todo-cache"
  description          = "Cache for the todo API"

  engine               = "valkey"
  engine_version       = "9.1"
  parameter_group_name = "default.valkey9" # cluster mode tắt
  node_type            = var.node_type
  num_cache_clusters   = var.nodes
  port                 = 6379

  subnet_group_name  = aws_elasticache_subnet_group.todo.name
  security_group_ids = [aws_security_group.cache.id]

  automatic_failover_enabled = var.nodes > 1 # replica tự thành primary khi primary lỗi
  multi_az_enabled           = var.nodes > 1

  transit_encryption_enabled = true # TLS giữa app và cache
  at_rest_encryption_enabled = true

  snapshot_retention_limit = 0 # cache: dữ liệu dựng lại được từ database, không cần backup
  apply_immediately        = true
}
```

Với ElastiCache, resource Terraform tên là **replication group**, đúng với khái niệm shard ở mục 2.3: `num_cache_clusters = 2` nghĩa là một shard có hai node, một primary và một replica (Terraform gọi mỗi node là một *cache cluster*, một cách gọi cũ của ElastiCache). `parameter_group_name = "default.valkey9"` là parameter group cho cluster mode tắt; bản cho cluster mode bật là `default.valkey9.cluster.on`.

Tôi không bật sao lưu (`snapshot_retention_limit = 0`): mọi thứ trong cache đều dựng lại được từ database. Nếu bạn dùng Valkey để lưu thứ không có ở đâu khác, như session, hãy cân nhắc bật nó.

Valkey cũng hỗ trợ mật khẩu (AUTH token) hoặc user và quyền (RBAC). Lab chỉ dựa vào Security Group và TLS: chỉ máy app nối được tới cổng 6379, và đường truyền được mã hoá. Với hệ thống thật, nên bật thêm RBAC.

`outputs.tf`:

```hcl
output "primary_endpoint" { value = aws_elasticache_replication_group.todo.primary_endpoint_address }
output "reader_endpoint" { value = aws_elasticache_replication_group.todo.reader_endpoint_address }
```

`terraform init`, rồi `plan`:

```
  # aws_elasticache_replication_group.todo will be created
  # aws_elasticache_subnet_group.todo will be created
  # aws_security_group.cache will be created
  # aws_vpc_security_group_ingress_rule.cache_from_app will be created
Plan: 4 to add, 0 to change, 0 to destroy.
```

`apply`:

```
aws_security_group.cache: Creation complete after 1s [id=sg-0a187b86e07022b8e]
aws_vpc_security_group_ingress_rule.cache_from_app: Creation complete after 1s [id=sgr-088fa951d1191624f]
aws_elasticache_subnet_group.todo: Creation complete after 2s [id=todo-cache]
aws_elasticache_replication_group.todo: Creation complete after 11m23s [id=todo-cache]

Outputs:

primary_endpoint = "master.todo-cache.owccay.apse1.cache.amazonaws.com"
reader_endpoint = "replica.todo-cache.owccay.apse1.cache.amazonaws.com"
```

```bash
aws elasticache describe-cache-clusters --show-cache-node-info \
  --query "CacheClusters[?ReplicationGroupId=='todo-cache'].[CacheClusterId,PreferredAvailabilityZone,CacheNodeType,EngineVersion]" --output text
aws elasticache describe-replication-groups --replication-group-id todo-cache \
  --query "ReplicationGroups[0].NodeGroups[0].NodeGroupMembers[].[CacheClusterId,CurrentRole]" --output text
```

```
todo-cache-001	ap-southeast-1b	cache.t4g.micro	9.1.0
todo-cache-002	ap-southeast-1a	cache.t4g.micro	9.1.0
todo-cache-001	primary
todo-cache-002	replica
```

#### 4. Cho app dùng cache

##### 4.1. Một client Valkey tối thiểu

Valkey nói giao thức **RESP** qua TCP: mỗi lệnh là một mảng các chuỗi, ví dụ `SET k v` được gửi thành `*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$1\r\nv\r\n`, và server trả về một dòng bắt đầu bằng `+` (thành công), `-` (lỗi), `:` (số) hoặc `$` (chuỗi). Với app thật, hãy dùng một thư viện như `redis-py` hoặc `valkey-py`. Todo API từ đầu series chỉ dùng thư viện chuẩn của Python, và cài thêm gói trên máy app không có Internet (Bài 15) là một việc riêng, nên tôi viết một client nhỏ, chỉ đủ cho `GET`, `SET` và `DEL`:

```python
# Bài 31: cache trong ElastiCache (Valkey). Valkey nói giao thức RESP qua TCP;
# đoạn dưới là một client tối thiểu bằng thư viện chuẩn, đủ cho GET, SET, DEL.
CACHE_HOST = os.environ.get("CACHE_HOST")
CACHE_PORT = int(os.environ.get("CACHE_PORT", "6379"))
CACHE_TTL = int(os.environ.get("CACHE_TTL", "30"))  # giây
CACHE_KEY = "todos:all"
_tls = ssl.create_default_context()
_local = threading.local()  # mỗi thread của server giữ một kết nối riêng


def _cache_conn():
    conn = getattr(_local, "cache", None)
    if conn is None:
        raw = socket.create_connection((CACHE_HOST, CACHE_PORT), timeout=0.5)
        sock = _tls.wrap_socket(raw, server_hostname=CACHE_HOST)  # ElastiCache bật TLS
        conn = _local.cache = (sock, sock.makefile("rb"))
    return conn


def _read_reply(f):
    line = f.readline()
    kind, rest = line[:1], line[1:-2]
    if kind in (b"+", b":"):
        return rest.decode()
    if kind == b"-":
        raise RuntimeError(rest.decode())
    if kind == b"$":
        n = int(rest)
        return None if n < 0 else f.read(n + 2)[:-2]
    raise RuntimeError(f"không hiểu trả lời: {line!r}")


def cache_cmd(*args):
    """Gửi một lệnh, ví dụ cache_cmd("SET", "k", "v", "EX", "30"). Lỗi thì bỏ kết nối."""
    msg = b"*%d\r\n" % len(args)
    for a in args:
        a = a if isinstance(a, bytes) else str(a).encode()
        msg += b"$%d\r\n%s\r\n" % (len(a), a)
    try:
        sock, f = _cache_conn()
        sock.sendall(msg)
        return _read_reply(f)
    except Exception:
        _local.cache = None
        raise
```

Mỗi thread của server giữ một kết nối TLS riêng tới Valkey và dùng lại nó, vì mở một kết nối TLS mới cho mỗi request tốn vài mili giây, cùng cỡ với chính câu truy vấn database mà ta muốn tránh. Timeout 0,5 giây: nếu cache chậm hơn thế, thà hỏi thẳng database còn hơn. Khi có lỗi, kết nối bị bỏ đi, lần sau mở lại.

##### 4.2. Cache-aside cho danh sách todo

`GET /api/todos` giờ gọi hàm mới `list_todos`, còn `POST` xoá key sau khi ghi thành công:

```python
    def do_GET(self):
        ...
        elif self.path == "/api/todos":
            self.list_todos()
        ...

    def do_POST(self):
        ...
        if CACHE_HOST:
            try:
                cache_cmd("DEL", CACHE_KEY)  # danh sách đã đổi: xoá bản cache cũ
            except Exception as e:
                print(f"cache error: {e!r}", flush=True)
        self.send_json(201, todo)

    def list_todos(self):
        """Cache-aside: đọc cache trước; không có thì đọc database rồi ghi vào cache."""
        if CACHE_HOST:
            try:
                cached = cache_cmd("GET", CACHE_KEY)
                if cached is not None:
                    return self.send_json(200, cached, {"X-Todo-Cache": "HIT"})
            except Exception as e:  # cache lỗi thì vẫn phục vụ từ database
                print(f"cache error: {e!r}", flush=True)
        try:
            data = json.dumps(load(), ensure_ascii=False).encode()
        except Exception as e:
            print(f"db error: {e!r}", flush=True)
            return self.send_json(503, {"error": "database không sẵn sàng"})
        if CACHE_HOST:
            try:
                cache_cmd("SET", CACHE_KEY, data, "EX", CACHE_TTL)
            except Exception as e:
                print(f"cache error: {e!r}", flush=True)
        self.send_json(200, data, {"X-Todo-Cache": "MISS" if CACHE_HOST else "OFF"})
```

Ba điểm quan trọng của đoạn này:

- **Cache lỗi không làm app lỗi.** Mọi lệnh tới cache nằm trong `try`; lỗi thì ghi log và đi tiếp tới database. Cache-aside cho phép điều này vì database luôn có đủ dữ liệu.
- **Xoá chứ không cập nhật** khi ghi. Nếu app đọc danh sách mới rồi `SET` lại, hai request ghi cùng lúc có thể đặt vào cache một bản cũ hơn bản trong database. Xoá đơn giản hơn: request đọc tiếp theo tự nạp bản mới.
- **TTL 30 giây** là lưới an toàn. Nếu có ai ghi thẳng vào database (như lệnh `psql` ở các bài trước), cache chỉ sai tối đa 30 giây.

Header `X-Todo-Cache` cho biết request được phục vụ từ cache (`HIT`) hay từ database (`MISS`), để kiểm tra từ bên ngoài. Bản đầu tiên tôi đặt tên header là `X-Cache`, và mục 5.1 sẽ cho thấy vì sao phải đổi. `send_json` được sửa để nhận thêm header và nhận cả dữ liệu đã là JSON dạng bytes, vì bản trong cache đã là JSON sẵn.

##### 4.3. Đưa cấu hình tới máy app

Stack `infra/asg` có thêm biến `cache_host`, và user data ghi nó vào file cấu hình khi có giá trị:

```bash
%{ if cache_host != "" ~}
CACHE_HOST=${cache_host}
%{ endif ~}
```

Có một giới hạn mới phải xử lý. User data của EC2 tối đa 16 KB, mà `app.py` giờ đã khoảng 14 KB và nằm nguyên trong user data. Cộng phần script còn lại, user data rất sát giới hạn. `asg.tf` chuyển từ `base64encode` sang `base64gzip`: Terraform nén user data bằng gzip trước khi mã hoá, và cloud-init trên Amazon Linux tự nhận ra rồi giải nén.

```hcl
  # Bài 31: user data tối đa 16 KB, mà app.py đã gần 14 KB. Nén gzip; cloud-init tự giải nén.
  user_data = base64gzip(templatefile("${path.module}/userdata.sh.tftpl", {
    ...
    cache_host    = var.cache_host
  }))
```

Cách bền hơn là không nhét code vào user data nữa, mà đóng gói app thành một AMI dựng sẵn hoặc một container image. Từ Bài 39, todo API chạy trong container trên ECS, và giới hạn này không còn liên quan.

Đặt `cache_host` trong `infra/asg/terraform.tfvars` thành output `primary_endpoint` của stack cache, rồi `plan` và `apply`:

```
  # aws_autoscaling_group.api will be updated in-place
  # aws_launch_template.api will be updated in-place
Plan: 0 to add, 2 to change, 0 to destroy.
```

#### 5. Đo và thử

##### 5.1. HIT và MISS, và một header bị ghi đè

Sau lần instance refresh đầu tiên, tôi gọi API ba lần và xem header:

```
$ curl -s -o /dev/null -D - https://todo.example.com/api/todos | grep -i "^x-cache"
x-cache: Miss from cloudfront
```

Cả ba lần đều thấy `x-cache: Miss from cloudfront`, không thấy `HIT` hay `MISS` của app. CloudFront tự thêm header `X-Cache` vào mọi phản hồi để cho biết **CloudFront** có cache phản hồi đó không (Bài 27), và nó thay header cùng tên từ origin. Behavior `/api/*` không cache, nên luôn là `Miss`. Tôi đổi tên header của app thành `X-Todo-Cache` rồi deploy lại:

```
$ curl -s -o /dev/null -D - https://todo.example.com/api/todos | grep -i "^x-todo-cache\|^x-cache"
x-todo-cache: MISS
x-cache: Miss from cloudfront
$ curl -s -o /dev/null -D - https://todo.example.com/api/todos | grep -i "^x-todo-cache\|^x-cache"
x-todo-cache: HIT
x-cache: Miss from cloudfront
$ curl -s -o /dev/null -D - https://todo.example.com/api/todos | grep -i "^x-todo-cache\|^x-cache"
x-todo-cache: HIT
x-cache: Miss from cloudfront
```

Lần đầu `MISS`: app đọc database rồi ghi vào cache. Hai lần sau `HIT`. Hai header nói về hai tầng cache khác nhau: `x-cache` của CloudFront, `x-todo-cache` của ElastiCache.

##### 5.2. Nhanh hơn bao nhiêu

Đo từ laptop thì thời gian đi qua Internet và CloudFront lấn át mọi khác biệt, nên tôi đo **ngay trên máy app**: script `bench.py` gọi `http://127.0.0.1:8000/api/todos` 200 lần, cách nhau 50 ms, và ghi lại thời gian từng request. Script `ssh-run.sh` (giống `db-forward.sh` của Bài 28, nhưng chạy một lệnh thay vì chuyển cổng) đẩy nó lên máy app qua EC2 Instance Connect Endpoint:

```python
# Gọi GET /api/todos ngay trên máy app (không qua ALB, CloudFront), đo thời gian từng request.
import statistics, time, urllib.request
N = 200
times, kinds = [], {}
for _ in range(N):
    t = time.perf_counter()
    with urllib.request.urlopen("http://127.0.0.1:8000/api/todos") as r:
        r.read(); k = r.headers.get("X-Todo-Cache", "-")
    times.append((time.perf_counter() - t) * 1000); kinds[k] = kinds.get(k, 0) + 1
    time.sleep(0.05)
times.sort()
print(f"{N} request, X-Todo-Cache: {kinds}")
print(f"trung vị {statistics.median(times):.1f} ms, p90 {times[int(N*0.9)]:.1f} ms, chậm nhất {times[-1]:.1f} ms")
```

```bash
bash ssh-run.sh 'python3 -' < bench.py
```

Trước khi đo, tôi đặt lại `aurora_min_acu = 0.5` trong stack `infra/db`: với min 0, request đầu tiên sau khi database tạm dừng trả 503 (Bài 30, mục 6.3), và phép đo sẽ sai. Chạy trước khi bật cache (lúc đó script còn đọc header `X-Cache`; dấu `-` nghĩa là không có header nào) và sau khi bật:

```
# Không có cache: đọc từ reader của Aurora
200 request, X-Cache: {'-': 200}
trung vị 22.6 ms, p90 26.5 ms, chậm nhất 240.6 ms

# Có cache
200 request, X-Todo-Cache: {'HIT': 200}
trung vị 5.6 ms, p90 7.0 ms, chậm nhất 33.3 ms
```

Trung vị giảm từ 22,6 ms xuống 5,6 ms. Phần lớn 22,6 ms là việc **mở kết nối** tới PostgreSQL: TCP, TLS, rồi đăng nhập, cho mỗi request, vì app không giữ kết nối database. Câu `SELECT` trên một bảng nhỏ chỉ mất một phần nhỏ trong đó. Cache nhanh hơn vì client Valkey dùng lại kết nối có sẵn và Valkey trả lời từ bộ nhớ. Với một app dùng connection pool cho database, khoảng cách sẽ nhỏ hơn; với câu truy vấn nặng (nhiều bảng, nhiều dòng), khoảng cách sẽ lớn hơn nhiều. Quan trọng hơn tốc độ: trong 200 request đó, database không phải làm gì.

##### 5.3. Lưu session

Ngoài cache, ElastiCache thường được dùng để lưu **session**: thông tin đăng nhập, giỏ hàng, những thứ cần theo người dùng qua nhiều request. Khi app chạy trên nhiều máy sau ALB, session không thể nằm trong bộ nhớ của một máy, vì request tiếp theo có thể tới máy khác. Bài 17 đã nói về sticky session như một cách chữa cháy; lưu session ở một chỗ chung là cách đúng.

Todo API chưa có đăng nhập, nên tôi thử trực tiếp bằng `vk.py`, một client nhỏ dùng cùng cách nói RESP như app, chạy trên laptop qua đường chuyển cổng tới primary endpoint (`bash db-forward.sh master.todo-cache.owccay.apse1.cache.amazonaws.com 16379 6379`; script giờ nhận thêm cổng đích):

```
$ python3 vk.py 16379 SET session:06a31a93d56620d6 '{"user":"an","cart":[3,7]}' EX 1800
OK
$ python3 vk.py 16379 GET session:06a31a93d56620d6
{"user":"an","cart":[3,7]}
$ python3 vk.py 16379 TTL session:06a31a93d56620d6
1799
$ python3 vk.py 16379 EXPIRE session:06a31a93d56620d6 1800
1
```

Mỗi session là một key có **TTL**: hết 30 phút không hoạt động thì Valkey tự xoá nó. Mỗi khi người dùng gửi request, app gọi `EXPIRE` để kéo dài thêm 30 phút. Không cần job dọn session cũ nào.

Khác với cache, session **không** dựng lại được từ database. Nếu node chứa nó mất dữ liệu, người dùng bị đăng xuất. Vì vậy, cache dùng cho session nên có replica và Multi-AZ, như cache của lab; muốn chặt hơn nữa thì bật data durability (mục 2.3) hoặc lưu session trong DynamoDB (Bài 32).

##### 5.4. Bộ nhớ và chính sách xoá

```
$ python3 vk.py 16379 INFO memory      # lọc bớt, chỉ giữ ba dòng
used_memory_human:6.88M
maxmemory_human:384.00M
maxmemory_policy:volatile-lru
```

Node `cache.t4g.micro` có 0,5 GiB, nhưng Valkey chỉ được dùng 384 MB: ElastiCache giữ lại một phần bộ nhớ cho chính engine (sao lưu, chép sang replica). Khi dữ liệu chạm `maxmemory`, Valkey phải xoá bớt key theo **eviction policy**. Mặc định của ElastiCache là `volatile-lru`: chỉ xoá những key **có TTL**, ưu tiên key lâu không được dùng. Key không có TTL sẽ không bao giờ bị xoá, và khi chỉ còn những key đó, lệnh ghi mới bị từ chối. Đây là thêm một lý do để mọi key trong cache đều có TTL. Policy đổi được trong parameter group, ví dụ `allkeys-lru` để xoá bất kỳ key nào.

##### 5.5. Failover của cache

Lệnh `test-failover` của ElastiCache giả lập primary hỏng. Trong lúc chạy, script `watch-cache.sh` gọi GET mỗi giây và POST mỗi 10 giây, in một dòng mỗi khi mã trả về hoặc `X-Todo-Cache` đổi, và cuối cùng đếm số request theo từng kết quả. POST định kỳ để xoá cache, nhờ vậy lúc bình thường ta thấy cả MISS lẫn HIT:

```bash
#!/bin/bash
# Gọi GET mỗi giây, in một dòng mỗi khi mã trả về hoặc X-Todo-Cache thay đổi.
# Mỗi 10 giây thêm một todo để xoá cache, cho có cả MISS lẫn HIT.
# Dùng: DOMAIN=example.com bash watch-cache.sh [giây]
D=${DOMAIN:?}; U=https://todo.$D/api/todos; DUR=${1:-300}; S=$(date +%s); last=""; n=0; LOG=$(mktemp)
while [ $(( $(date +%s)-S )) -lt $DUR ]; do
  n=$((n+1))
  [ $((n % 10)) = 0 ] && curl -s -o /dev/null -X POST $U -H "Content-Type: application/json" -d '{"title": "watch-cache"}'
  r=$(curl -s -o /dev/null -D - --max-time 5 $U | tr -d '\r' | awk -F': ' '/^HTTP/{c=$0} tolower($1)=="x-todo-cache"{x=$2} END{split(c,a," "); print a[2]" "x}')
  echo "$r" >> "$LOG"
  [ "$r" != "$last" ] && echo "$(date +%T) $r"; last=$r; sleep 1
done
sort "$LOG" | uniq -c
```

Tôi chạy nó trong một terminal (`DOMAIN=example.com bash watch-cache.sh 420`), rồi gọi failover ở terminal khác:

```bash
aws elasticache test-failover --replication-group-id todo-cache --node-group-id 0001 --query "ReplicationGroup.Status"
```

```
"available"
```

```
17:39:56 200 MISS
17:39:57 200 HIT
17:40:08 200 MISS
17:40:39 200 HIT
17:40:41 200 MISS
17:40:42 200 HIT
17:40:52 200 MISS
17:40:54 200 HIT
...
 297 200 HIT
  52 200 MISS
```

Sự kiện của ElastiCache:

```
2026-12-13T10:40:08.719000+00:00	todo-cache	Test Failover API called for node group 0001
2026-12-13T10:40:29.096000+00:00	todo-cache-002	Failover from master node todo-cache-002 to replica node todo-cache-001 completed
```

Failover mất khoảng 21 giây. Trong cả khoảng đó, từ 17:40:08 tới 17:40:38, mọi request đều `200 MISS`: cache không trả lời, và app đọc thẳng từ database. **Không có request nào lỗi** trong 349 request của phép thử. Log của app cho thấy chuyện xảy ra bên dưới:

```
2026-12-13T10:40:09+0000 cache error: RuntimeError("không hiểu trả lời: b''")
2026-12-13T10:40:09+0000 cache error: ConnectionRefusedError(111, 'Connection refused')
2026-12-13T10:40:11+0000 cache error: RuntimeError("không hiểu trả lời: b''")
2026-12-13T10:40:12+0000 cache error: ConnectionRefusedError(111, 'Connection refused')
```

Kết nối cũ bị đóng (Valkey trả về chuỗi rỗng), rồi kết nối mới bị từ chối trong lúc primary endpoint chuyển sang node mới, và mỗi lần như vậy app đi thẳng tới database. Đây là điểm mạnh của cache-aside: cache chỉ làm app nhanh hơn, không phải là thứ app cần để chạy.

Một chi tiết khi làm lab: lần `test-failover` thứ hai bị từ chối với `TestFailoverNotAvailableFault: Test failover already in progress` trong khoảng 13 phút sau lần đầu, cho tới khi node cũ khôi phục xong (`Finished recovery for cache nodes`). Đừng lập kế hoạch thử failover nhiều lần liên tiếp.

#### 6. Kiểm tra

##### 6.1. Đọc lại cấu hình

| Thành phần | Cấu hình | Vì sao |
|---|---|---|
| `todo-cache` | Valkey 9.1, cluster mode tắt, một shard: một primary và một replica `cache.t4g.micro` ở hai AZ | Dữ liệu cache nhỏ, vừa một node; replica để failover |
| Multi-AZ, auto-failover | Bật | Primary hỏng thì replica tự thay, khoảng 20 giây |
| Mã hoá | TLS trên đường truyền, mã hoá dữ liệu lưu trữ | Client phải hỗ trợ TLS |
| Mạng | Subnet private, cổng 6379 chỉ từ Security Group của máy app | Cache không có mật khẩu trong lab, nên Security Group là lớp bảo vệ chính |
| App | Cache-aside cho `GET /api/todos`, xoá key khi `POST`, TTL 30 giây, header `X-Todo-Cache` | Cache lỗi thì app vẫn phục vụ từ database |
| Sao lưu | Tắt | Dữ liệu cache dựng lại được từ database |

##### 6.2. Chạy script kiểm tra

```bash
#!/bin/bash
# Kiểm tra lab Bài 31. Dùng: DOMAIN=example.com bash check-31.sh
D=${DOMAIN:?}; U=https://todo.$D/api/todos; pass=0; fail=0
ok()  { echo "PASS  $1"; pass=$((pass+1)); }
bad() { echo "FAIL  $1"; fail=$((fail+1)); }
xcache() { curl -s -o /dev/null -D - "$U" | tr -d '\r' | awk -F': ' 'tolower($1)=="x-todo-cache"{print $2}'; }

g=$(aws elasticache describe-replication-groups --replication-group-id todo-cache \
  --query "ReplicationGroups[0].[Status,AutomaticFailover,MultiAZ,TransitEncryptionEnabled,length(MemberClusters)]" --output text)
[[ "$g" == "available	enabled	enabled	True	2" ]] && ok "1. todo-cache available, 2 node, Multi-AZ, auto-failover, TLS" || bad "1. $g"

azs=$(aws elasticache describe-cache-clusters --query "CacheClusters[?ReplicationGroupId=='todo-cache'].PreferredAvailabilityZone" --output text | tr '\t' '\n' | sort -u | wc -l | tr -d ' ')
[ "$azs" = 2 ] && ok "2. hai node ở hai AZ" || bad "2. số AZ: $azs"

title="check-31 $(date +%s)"
c=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$U" -H "Content-Type: application/json" -d "{\"title\": \"$title\"}")
[ "$c" = 201 ] && ok "3. POST: 201" || bad "3. POST: $c"

first=$(xcache); second=$(xcache)
[[ "$first" == MISS && "$second" == HIT ]] && ok "4. sau khi ghi: lần đọc đầu MISS, lần sau HIT" || bad "4. X-Todo-Cache: $first, $second"

curl -s "$U" | grep -q "$title" && ok "5. bản cache có todo vừa ghi" || bad "5. cache không có todo vừa ghi"

echo "Kết quả: $pass PASS, $fail FAIL"
```

```
PASS  1. todo-cache available, 2 node, Multi-AZ, auto-failover, TLS
PASS  2. hai node ở hai AZ
PASS  3. POST: 201
PASS  4. sau khi ghi: lần đọc đầu MISS, lần sau HIT
PASS  5. bản cache có todo vừa ghi
Kết quả: 5 PASS, 0 FAIL
```

#### Dọn tài nguyên

Đây là bài cuối của batch về database, và bài tiếp theo (DynamoDB) không cần ALB, máy app hay database quan hệ. Tôi xoá mọi thứ tốn tiền, chỉ giữ hosted zone và stack `infra/network` (không tốn tiền). Thứ tự quan trọng: Security Group của cache và của database đều có rule tham chiếu tới Security Group của máy app, nên phải xoá chúng trước stack `infra/asg`.

1. Xem trước bằng `terraform plan -destroy` cho từng stack, để chắc chỉ những gì của stack đó bị xoá:

```
web: Plan: 0 to add, 0 to change, 23 to destroy.
cache: Plan: 0 to add, 0 to change, 4 to destroy.
db: Plan: 0 to add, 0 to change, 13 to destroy.
```

2. Xoá ba stack `infra/web`, `infra/cache` và `infra/db`. Chúng độc lập với nhau nên chạy song song được. Tôi dùng `-auto-approve` vì vừa đọc plan ở bước 1; script in thêm mã thoát và thời gian của từng stack:

```bash
for s in web cache db; do
  ( S=$(date +%s); terraform -chdir=infra/$s destroy -auto-approve > $s-destroy.log 2>&1
    echo "$s destroy=$? $(( $(date +%s)-S ))s" ) &
done; wait
grep -h "Destroy complete" *-destroy.log
```

```
web destroy=0 267s
cache destroy=0 637s
db destroy=0 706s
Destroy complete! Resources: 23 destroyed.
Destroy complete! Resources: 4 destroyed.
Destroy complete! Resources: 13 destroyed.
```

3. Xoá EC2 Instance Connect Endpoint của Bài 28, tạo bằng CLI nên Terraform không quản lý. Phải gỡ hai rule nối Security Group của nó với Security Group của máy app trước, nếu không, Security Group nào cũng không xoá được vì đang bị bên kia tham chiếu:

```bash
aws ec2 revoke-security-group-ingress --group-id <sg máy app> --security-group-rule-ids <rule 22 từ SG của EICE>
aws ec2 revoke-security-group-egress --group-id <sg của EICE> --security-group-rule-ids <rule 22 tới SG máy app>
aws ec2 delete-instance-connect-endpoint --instance-connect-endpoint-id <id EICE>
aws ec2 delete-security-group --group-id <sg của EICE>
```

4. Cuối cùng, `infra/asg`, cũng `plan -destroy` trước rồi mới `destroy`:

```
Plan: 0 to add, 0 to change, 23 to destroy.
Destroy complete! Resources: 23 destroyed.
```

5. Kiểm tra không còn gì sót lại:

```bash
# leftover.sh: đếm những gì còn lại, mỗi dòng một loại
aws rds describe-db-instances --query "length(DBInstances)"
aws rds describe-db-clusters --query "length(DBClusters)"
aws rds describe-db-snapshots --snapshot-type manual --query "length(DBSnapshots)"
aws rds describe-db-instance-automated-backups --query "length(DBInstanceAutomatedBackups)"
aws elasticache describe-replication-groups --query "length(ReplicationGroups)"
aws elasticache describe-snapshots --query "length(Snapshots)"
aws ec2 describe-instances --filters Name=instance-state-name,Values=pending,running,stopping,stopped --query "length(Reservations)"
aws elbv2 describe-load-balancers --query "length(LoadBalancers)"
aws ec2 describe-instance-connect-endpoints --query "length(InstanceConnectEndpoints[?State!='delete-complete'])"
aws ec2 describe-vpc-endpoints --query "length(VpcEndpoints[?VpcEndpointType=='Interface'])"
aws secretsmanager list-secrets --query "length(SecretList)"
aws cloudfront list-distributions --query "length(DistributionList.Items || \`[]\`)"

bash leftover.sh | paste -sd " " -
```

```
0 0 0 0 0 0 0 0 0 0 0 0
```

#### Tóm tắt

- **ElastiCache** chạy cache trong bộ nhớ với ba engine: **Valkey** (khuyến nghị, rẻ hơn Redis OSS), **Redis OSS**, **Memcached** (chỉ key-value, không replica, không lưu xuống đĩa).
- **Serverless**: không chọn cỡ, tự co giãn, tính theo GB dữ liệu và ECPU. **Node-based**: chọn node type, số shard, số replica.
- Một **shard** gồm một **primary** và tối đa 5 **replica**. **Cluster mode tắt**: một shard, scale up; **bật**: tới 500 shard, dữ liệu chia theo 16.384 slot, scale out.
- Easy create với cấu hình Production tạo 9 node `cache.r8g.xlarge`; luôn đọc bảng mặc định trước khi bấm Create.
- **Cache-aside**: đọc cache trước, miss thì đọc database rồi ghi vào cache kèm TTL; khi ghi thì xoá key. Cache lỗi thì app vẫn chạy. **Write-through**: ghi cả database lẫn cache, dữ liệu luôn mới nhưng cache chứa cả thứ không ai đọc.
- Mọi key trong cache nên có **TTL**. Mặc định `volatile-lru` chỉ xoá key có TTL khi đầy bộ nhớ.
- Trong lab, cache giảm thời gian trả lời trên máy app từ khoảng 22,6 ms xuống 5,6 ms (trung vị), chủ yếu nhờ không phải mở kết nối tới database mỗi request.
- **Session** lưu trong ElastiCache để mọi máy sau ALB cùng thấy, mỗi session một key có TTL. Session không dựng lại được, nên cần replica và Multi-AZ.
- Failover của cache mất khoảng 20 giây; với cache-aside, app không lỗi request nào.
- CloudFront ghi đè header `X-Cache` từ origin; đặt tên header riêng cho app.
- User data của EC2 tối đa 16 KB; `base64gzip` giúp tạm thời, đóng gói app thành image là cách bền.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Giảm tải đọc cho database, cùng một câu truy vấn lặp lại nhiều lần" | **ElastiCache** với cache-aside |
| "Lưu session cho app chạy trên nhiều EC2 sau load balancer" | **ElastiCache** (Valkey/Redis OSS) hoặc DynamoDB |
| "Cache cần replica, Multi-AZ, tự failover, kiểu dữ liệu phong phú" | **Valkey / Redis OSS**, không phải Memcached |
| "Cache đơn giản, nhiều luồng, không cần sao chép hay lưu xuống đĩa" | **Memcached** |
| "Dữ liệu trong cache phải luôn khớp database ngay sau khi ghi" | **Write-through** |
| "Chỉ cache dữ liệu thật sự được đọc, chấp nhận dữ liệu cũ trong thời gian ngắn" | **Cache-aside** (lazy loading) kèm **TTL** |
| "Dữ liệu cache vượt bộ nhớ của một node lớn nhất" | **Cluster mode enabled**, thêm shard |
| "Bảng xếp hạng thời gian thực" | Valkey/Redis OSS **sorted set** |
| "Mã hoá dữ liệu giữa app và cache" | **Encryption in transit** (TLS) |
| "Yêu cầu xác thực khi kết nối tới cache" | **AUTH token** hoặc **RBAC** của Valkey/Redis OSS |
| "Không muốn chọn cỡ node, tải lên xuống thất thường" | **ElastiCache Serverless** |

#### Câu hỏi ôn tập

**Câu 1.** Một trang tin tức chạy trên EC2 sau ALB, đọc bài viết từ Aurora. Cùng một số bài được đọc hàng nghìn lần mỗi phút, khiến reader của Aurora quá tải. Bài viết ít khi sửa, và chấp nhận hiển thị bản cũ trong một phút sau khi sửa. Cách nào giảm tải hiệu quả nhất?

- A. Thêm năm Aurora Replica.
- B. Đặt ElastiCache trước database, dùng cache-aside với TTL 60 giây.
- C. Chuyển Aurora sang I/O-Optimized.
- D. Bật Multi-AZ cho Aurora.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Cache-aside phục vụ các bài đọc nhiều từ bộ nhớ; TTL 60 giây khớp với yêu cầu về độ cũ (mục 1.2). A giúp được nhưng tốn hơn nhiều và mỗi replica vẫn phải chạy từng câu truy vấn. C đổi cách tính tiền, không giảm tải. D chỉ tăng tính sẵn sàng.
</details>

**Câu 2.** Một app chạy trên Auto Scaling Group lưu session của người dùng trong bộ nhớ của từng máy. Khi ASG scale in, người dùng bị đăng xuất. Cách nào sửa triệt để?

- A. Bật sticky session trên ALB.
- B. Lưu session trong ElastiCache for Valkey có replica và Multi-AZ.
- C. Tắt scale in của ASG.
- D. Lưu session trong instance store của từng máy.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Session nằm ở một chỗ chung, máy nào cũng đọc được, và không mất khi một máy bị xoá (mục 5.3). A chỉ giữ người dùng ở một máy; máy đó bị xoá thì session vẫn mất. C tốn tiền và không chống được máy hỏng. D mất dữ liệu khi máy dừng.
</details>

**Câu 3.** Một đội cần cache cho app, yêu cầu: tự failover khi node lỗi, sao lưu được, hỗ trợ sorted set cho bảng xếp hạng. Engine nào phù hợp?

- A. Memcached.
- B. Valkey.
- C. DynamoDB Accelerator (DAX).
- D. CloudFront.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Valkey có replica, Multi-AZ với auto-failover, snapshot và các kiểu dữ liệu như sorted set (mục 1). Memcached không có replica, không sao lưu, chỉ có key-value. DAX chỉ cache cho DynamoDB. CloudFront cache phản hồi HTTP ở edge, không phải kho dữ liệu cho app.
</details>

**Câu 4.** Một app dùng ElastiCache for Valkey với cluster mode tắt trên node `cache.r7g.large`. Dữ liệu cache tăng nhanh và sắp vượt bộ nhớ của node lớn nhất mà công ty chấp nhận trả tiền. Nên làm gì để tiếp tục tăng dung lượng?

- A. Thêm replica.
- B. Chuyển sang cluster mode enabled và thêm shard.
- C. Tăng TTL của mọi key.
- D. Chuyển sang Memcached.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Cluster mode enabled chia dữ liệu ra nhiều shard, mỗi shard giữ một phần dữ liệu (mục 2.3). A chỉ tạo thêm bản sao của cùng dữ liệu, không thêm dung lượng. C làm dữ liệu nằm lâu hơn, tốn bộ nhớ hơn. D bỏ mất replica và failover.
</details>

**Câu 5.** Sau khi thêm ElastiCache theo kiểu cache-aside, người dùng phàn nàn rằng thêm một mục mới xong, tải lại trang vẫn không thấy mục đó trong vài phút. Nguyên nhân có khả năng nhất và cách sửa là gì?

- A. Cache quá nhỏ; tăng node type.
- B. App không xoá (hoặc cập nhật) key trong cache khi ghi, nên bản cũ nằm tới hết TTL; xoá key sau khi ghi thành công.
- C. Replica chậm; tắt Multi-AZ.
- D. Thiếu TLS; bật encryption in transit.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Với cache-aside, bản trong cache chỉ mới lại khi hết TTL hoặc khi app xoá key. Todo API xoá `todos:all` sau mỗi `POST` thành công (mục 4.2). A, C và D không liên quan tới việc dữ liệu cũ.
</details>

Đây là bài cuối của phần database quan hệ và cache. Bài 32 chuyển sang **DynamoDB**, database NoSQL của AWS: không có server để chọn cỡ, không có kết nối để giữ, và một cách thiết kế bảng khác hẳn những gì ta đã làm với PostgreSQL.
