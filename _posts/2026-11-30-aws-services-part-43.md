---
layout: post
title:  "372. AWS cho backend developer (Bài 43: API Gateway: HTTP API và REST API, stage, JWT authorizer, throttling, custom domain)."
date:   2026-11-30 15:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, API Gateway, Lambda, Cognito, Serverless, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 43
---
Ở Bài 41 và 42, `todo-api` nhận request qua Function URL: một URL do Lambda cấp, không có kiểm tra đăng nhập, không giới hạn tốc độ, không có tên miền riêng. Mọi việc đó đều phải viết trong code của function. **API Gateway** là dịch vụ đứng trước function để làm những việc chung của một API: định tuyến theo method và path, kiểm tra token, giới hạn số request, ghi access log, gắn tên miền và chứng chỉ HTTPS. Function chỉ còn lo nghiệp vụ.

Bài này đặt một **HTTP API** trước alias `live` của `todo-api`, bảo vệ các route todo bằng JWT do Cognito (Bài 36) phát hành, đặt giới hạn tốc độ và gắn tên miền `api.example.com`. Sau đó tạo thêm một **REST API** với API key và usage plan, để thấy hai loại API khác nhau ở đâu, vì đề thi hỏi nhiều về sự khác nhau này.

> **Trong bài này**
> - **Bạn sẽ làm được:** chọn giữa HTTP API, REST API và Function URL; tạo HTTP API gọi Lambda qua alias; dùng JWT authorizer với Cognito; đặt throttling cho stage và đọc access log; tạo REST API với API key và usage plan; gắn custom domain với chứng chỉ ACM; cấu hình CORS.
> - **Thời gian:** khoảng 2 giờ.
> - **Chi phí:** gần như 0: vài trăm request (HTTP API 1,25 USD và REST API 4,25 USD cho mỗi triệu request ở Singapore), chứng chỉ ACM miễn phí, Cognito trong mức miễn phí.
> - **Cần có:** function `todo-api` với alias `live` (Bài 42), user pool Cognito (stack `infra/auth` của Bài 36), hosted zone của tên miền trong Route 53 (Bài 20).
> - **Đề thi SAA-C03:** đề hay hỏi: API Gateway trước Lambda cho API serverless, throttling và lỗi 429, usage plan và API key cho khách hàng, Cognito user pool authorizer, caching của REST API, edge-optimized, regional và private endpoint, chứng chỉ ACM cho custom domain.

> **Thuật ngữ trong bài**
> - **Route**: cặp method và path, ví dụ `GET /api/todos`, được gắn với một integration.
> - **Integration**: nơi API Gateway chuyển request tới: Lambda, một URL HTTP, hoặc một dịch vụ AWS.
> - **Stage**: một bản triển khai của API có URL riêng, ví dụ `v1`, `prod`; mỗi stage có cấu hình throttling, log riêng.
> - **Authorizer**: bước kiểm tra quyền trước khi request tới integration.
> - **JWT authorizer**: authorizer của HTTP API, tự kiểm tra một JSON Web Token theo issuer và audience.
> - **API key, usage plan**: chuỗi khoá cấp cho từng khách hàng của REST API, và gói giới hạn tốc độ, số request mỗi ngày gắn với khoá đó.
> - **CORS**: cơ chế trình duyệt hỏi server xem trang ở domain khác có được gọi API hay không.

#### 1. Chọn loại API

API Gateway có ba loại API: **HTTP API**, **REST API** và **WebSocket API** (kết nối hai chiều, cho chat, thông báo thời gian thực). Với API trả JSON, lựa chọn là giữa HTTP API, REST API, và Function URL của Bài 41:

| | Function URL | HTTP API | REST API |
|---|---|---|---|
| Giá request (Singapore) | Chỉ trả tiền Lambda | 1,25 USD mỗi triệu | 4,25 USD mỗi triệu |
| Định tuyến | Một URL cho cả function | Route theo method, path | Resource và method, mapping template |
| Xác thực | IAM hoặc không | JWT (Cognito, OIDC), Lambda authorizer, IAM | Cognito user pool, Lambda authorizer, IAM, API key |
| Throttling | Không (chỉ concurrency của Lambda) | Theo stage và route | Theo stage, method, và từng API key qua usage plan |
| Cache response | Không | Không | Có |
| Request validation, chuyển đổi request | Không | Không | Có |
| WAF, private endpoint, edge-optimized | Không | Không | Có |
| Payload gửi cho Lambda | 2.0 | 2.0 (hoặc 1.0) | 1.0 |

Quy tắc chọn: Function URL cho webhook hay công cụ nội bộ đơn giản. HTTP API cho phần lớn API mới: rẻ hơn khoảng ba lần, độ trễ thấp hơn, đủ JWT và CORS. REST API khi cần một tính năng chỉ nó có: API key và usage plan cho khách hàng trả tiền, cache, WAF, private API trong VPC, chuyển đổi request mà không cần code. Đề thi SAA thường mặc định "API Gateway" là REST API, vì phần lớn các tính năng được hỏi chỉ có ở REST API.

#### 2. Tạo HTTP API bằng Terraform

Stack mới `infra/apigw`. Phần chính trong `main.tf`:

```hcl
resource "aws_apigatewayv2_api" "http" {
  name          = "todo-http"
  protocol_type = "HTTP"

  # Trình duyệt ở https://todo.<domain> được gọi API này
  cors_configuration {
    allow_origins = ["https://todo.${var.domain}"]
    allow_methods = ["GET", "POST", "OPTIONS"]
    allow_headers = ["authorization", "content-type"]
    max_age       = 3600
  }
}

resource "aws_apigatewayv2_integration" "live" {
  api_id                 = aws_apigatewayv2_api.http.id
  integration_type       = "AWS_PROXY"
  integration_uri        = data.aws_lambda_alias.live.arn
  payload_format_version = "2.0"
  timeout_milliseconds   = 10000
}
```

Integration trỏ tới **alias** `live`, không phải `$LATEST`: deploy version mới của function là đổi alias (Bài 42), không phải sửa API. `payload_format_version = "2.0"` là dạng event giống Function URL, nên handler của Bài 41 chạy được mà không phải sửa.

Route và stage:

```hcl
# Route nào cần đăng nhập
locals {
  routes = {
    "GET /api/info"   = false
    "GET /api/burn"   = false
    "GET /api/todos"  = true
    "POST /api/todos" = true
  }
}

resource "aws_apigatewayv2_route" "http" {
  for_each = local.routes

  api_id             = aws_apigatewayv2_api.http.id
  route_key          = each.key
  target             = "integrations/${aws_apigatewayv2_integration.live.id}"
  authorization_type = each.value ? "JWT" : "NONE"
  authorizer_id      = each.value ? aws_apigatewayv2_authorizer.cognito.id : null
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.http.id
  name        = "$default"
  auto_deploy = true

  default_route_settings {
    throttling_rate_limit  = var.rate_limit
    throttling_burst_limit = var.burst_limit
  }

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.http.arn
    format = jsonencode({
      requestId          = "$context.requestId"
      ip                 = "$context.identity.sourceIp"
      routeKey           = "$context.routeKey"
      status             = "$context.status"
      latency            = "$context.responseLatency"
      integrationLatency = "$context.integrationLatency"
      error              = "$context.error.message"
      authorizerError    = "$context.authorizer.error"
    })
  }
}

resource "aws_lambda_permission" "http" {
  statement_id  = "apigw-http"
  action        = "lambda:InvokeFunction"
  function_name = data.aws_lambda_alias.live.function_name
  qualifier     = data.aws_lambda_alias.live.name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.http.execution_arn}/*/*"
}
```

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `route_key` | Method và path, có thể dùng `{id}`, `{proxy+}`, hoặc `$default` để bắt mọi request | Bốn route cụ thể | Nhiều route: dùng `ANY /{proxy+}` và định tuyến trong code |
| Stage `name` | `$default` cho URL không có tiền tố; tên khác (`dev`, `prod`) thêm tiền tố vào URL | `$default` | Muốn nhiều môi trường trên một API: nhiều stage, mỗi stage gọi một alias khác qua stage variable |
| `auto_deploy` | Mọi thay đổi route, integration được đưa lên stage ngay | `true` | Production muốn kiểm soát: `false`, tạo deployment thủ công |
| `throttling_rate_limit`, `throttling_burst_limit` | Số request mỗi giây trung bình và số request nhận dồn cùng lúc | 5 và 10 (rất thấp, để thấy 429) | Đặt theo khả năng chịu tải của backend; mặc định theo giới hạn tài khoản 10.000 request/giây |
| `access_log_settings` | Ghi một dòng log cho mỗi request, định dạng tuỳ chọn bằng biến `$context` | JSON với status, latency, lỗi authorizer | Thêm `$context.authorizer.claims.sub` để biết người dùng nào gọi |

`aws_lambda_permission` là **resource-based policy** của Lambda (giống Function URL ở Bài 41): API Gateway gọi function bằng quyền của chính nó, và function phải cho phép điều đó. Thiếu permission, API trả 500 và access log ghi lỗi gọi integration.

`terraform apply` tạo 20 tài nguyên (gồm cả REST API ở mục 6). Output:

```text
$ terraform -chdir=infra/apigw output
http_url = "https://<http-id>.execute-api.ap-southeast-1.amazonaws.com"
partner_key_id = "<key-id>"
rest_url = "https://<rest-id>.execute-api.ap-southeast-1.amazonaws.com/v1"
```

#### 3. Gọi thử

Handler được sửa để `/api/info` trả thêm dạng payload, stage và người gọi (`owner`), và để đọc được cả payload 1.0 của REST API:

```python
def owner_of(event):
    # Khi đứng sau API Gateway có authorizer (Bài 43), claims nằm trong requestContext:
    # HTTP API (payload 2.0) đặt ở authorizer.jwt.claims, REST API (payload 1.0) ở authorizer.claims.
    auth = event.get("requestContext", {}).get("authorizer") or {}
    claims = auth.get("jwt", {}).get("claims") or auth.get("claims") or {}
    return claims.get("sub", OWNER)

    # Payload 2.0 (Function URL, HTTP API) dùng rawPath và requestContext.http;
    # payload 1.0 (REST API) dùng path và httpMethod.
    method = event.get("requestContext", {}).get("http", {}).get("method") or event.get("httpMethod", "GET")
    path = event.get("rawPath") or event.get("path", "/")
```

Thay đổi code tạo version 7 của function, và alias `live` trỏ tới version 7. Gọi ba route:

```text
$ curl -s $HTTP/api/info | jq .
{
  "version": "l5",
  "function": "todo-api",
  "function_version": "7",
  "memory_mb": 256,
  "env_age_s": 0.0,
  "invocations_in_env": 1,
  "payload_version": "2.0",
  "stage": "$default",
  "owner": "public"
}
$ curl -s -i $HTTP/api/todos
HTTP/2 401 
date: Mon, 14 Dec 2026 11:48:26 GMT
content-type: application/json
content-length: 26
www-authenticate: Bearer

{"message":"Unauthorized"}
$ curl -s -i $HTTP/api/nothing
HTTP/2 404 
date: Mon, 14 Dec 2026 11:48:26 GMT
content-type: application/json
content-length: 23

{"message":"Not Found"}
```

- `/api/info` không cần đăng nhập. `env_age_s: 0.0` và `invocations_in_env: 1`: request đầu tiên gặp cold start. `function_version: "7"` xác nhận API gọi qua alias.
- `/api/todos` trả **401** ngay tại API Gateway: route này gắn JWT authorizer và request không có token. Header `www-authenticate: Bearer` cho client biết cần gửi loại token nào.
- `/api/nothing` trả **404** `{"message":"Not Found"}` của API Gateway, không phải 404 của handler: không có route nào khớp, nên Lambda không được gọi.

#### 4. JWT authorizer với Cognito

##### 4.1. Cấu hình

```hcl
resource "aws_apigatewayv2_authorizer" "cognito" {
  api_id           = aws_apigatewayv2_api.http.id
  name             = "cognito"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]

  jwt_configuration {
    issuer   = data.terraform_remote_state.auth.outputs.issuer
    audience = [data.terraform_remote_state.auth.outputs.client_id]
  }
}
```

Issuer và client id đọc từ state của stack `infra/auth` (Bài 36), stack này đã được apply lại cho bài này. Với mỗi request vào route có authorizer, API Gateway:

1. Lấy token từ header `Authorization` (bỏ tiền tố `Bearer`).
2. Tải JWKS (khoá công khai) từ `<issuer>/.well-known/jwks.json` và kiểm tra chữ ký. JWKS được cache, không tải lại mỗi request.
3. Kiểm tra `iss` khớp issuer, `exp` chưa qua, và `aud` (ID token) hoặc `client_id` (access token) nằm trong danh sách audience.
4. Nếu hợp lệ, đưa các claim vào `event.requestContext.authorizer.jwt.claims` rồi gọi Lambda.

![Trang Manage authorizers của HTTP API: authorizer cognito kiểu JWT, identity source là header Authorization, issuer là URL của user pool, audience là client id](/assets/images/post_372/console-01-authorizer.jpg)

##### 4.2. Hai người dùng, hai danh sách todo

Tạo hai người dùng `lan@example.com` và `minh@example.com` bằng `admin-create-user` và `admin-set-user-password` như Bài 36, rồi đăng nhập bằng CLI:

```text
$ aws cognito-idp initiate-auth --client-id $CLIENT --auth-flow USER_PASSWORD_AUTH \
    --auth-parameters USERNAME=lan@example.com,PASSWORD="$PW" > tok-lan.json   # tương tự cho minh@example.com
$ ID_LAN=$(jq -r .AuthenticationResult.IdToken tok-lan.json)
$ curl -s -X POST $HTTP/api/todos -H "Authorization: Bearer $ID_LAN" -d '{"title": "Đọc tài liệu API Gateway"}' | jq -c .
{"id":"1797248919846-067dc7","title":"Đọc tài liệu API Gateway","created_at":1797248919}
$ curl -s $HTTP/api/todos -H "Authorization: Bearer $ID_LAN" | jq -c ".[] | {title}"
{"title":"Đọc tài liệu API Gateway"}
$ curl -s $HTTP/api/todos -H "Authorization: Bearer $ID_MINH" | jq -c .
[]
$ curl -s $HTTP/api/info -H "Authorization: Bearer $ID_LAN" | jq -c "{owner}"     # route không gắn authorizer
{"owner":"public"}
```

Handler lấy `sub` trong claims làm owner, nên Lan thấy todo của mình, Minh nhận danh sách rỗng. Dòng cuối đáng chú ý: Lan gửi token tới `/api/info`, nhưng route này không gắn authorizer, nên API Gateway không đọc token và handler thấy `owner: public`. Token chỉ có tác dụng trên route có authorizer; muốn biết người gọi ở một route công khai, function phải tự kiểm tra token.

##### 4.3. Token không hợp lệ

```text
$ curl -s -o /dev/null -w "%{http_code}\n" $HTTP/api/todos -H "Authorization: Bearer $AC_LAN"    # access token
200
$ BAD=...   # ID token của Lan, sửa sub trong payload thành 0000..., giữ nguyên chữ ký
$ curl -s -i $HTTP/api/todos -H "Authorization: Bearer $BAD" | grep -E "^HTTP|^www-auth|^\{"
HTTP/2 401 
www-authenticate: Bearer scope="" error="invalid_token" error_description="crypto/rsa: verification error"
{"message":"Unauthorized"}
$ curl -s -i $HTTP/api/todos -H "Authorization: Bearer abc" | grep -E "^HTTP|^www-auth|^\{"
HTTP/2 401 
www-authenticate: Bearer scope="" error="invalid_token" error_description="token contains an invalid number of segments"
{"message":"Unauthorized"}
```

Access token cũng được chấp nhận: nó không có claim `aud` nhưng có `client_id` khớp audience. Token bị sửa một claim thì chữ ký không còn khớp (`crypto/rsa: verification error`), dù chữ ký vẫn là chữ ký thật của Cognito. Đây là lý do server phải kiểm tra chữ ký: phần payload của JWT chỉ là base64, ai cũng sửa được.

Access log của stage cho thấy các request bị từ chối không tới Lambda:

```text
$ aws logs filter-log-events --log-group-name /aws/apigateway/todo-http --start-time $START --query "events[].message" --output text   # một vài dòng
{"authorizerError":"missing: token not provided","error":"Unauthorized","integrationLatency":"-","ip":"14.191.x.x","latency":"0","requestId":"IX6dpiCSSQ0EMsA=","routeKey":"GET /api/todos","status":"401"}
{"authorizerError":"-","error":"-","integrationLatency":"145","ip":"14.191.x.x","latency":"196","requestId":"IX6fyibQyQ0EN1A=","routeKey":"POST /api/todos","status":"201"}
{"authorizerError":"invalid_token: crypto/rsa: verification error","error":"Unauthorized","integrationLatency":"-","ip":"14.191.x.x","latency":"32","requestId":"IX6hgiFdSQ0EMYQ=","routeKey":"GET /api/todos","status":"401"}
{"authorizerError":"invalid_token: token contains an invalid number of segments","error":"Unauthorized","integrationLatency":"-","ip":"14.191.x.x","latency":"0","requestId":"IX6hih_nyQ0EMTA=","routeKey":"GET /api/todos","status":"401"}
```

Ở các dòng 401, `integrationLatency` là `-`: Lambda không được gọi, không tốn tiền Lambda, và request bị chặn trong vài mili giây. `authorizerError` ghi lý do cụ thể, rất có ích khi client báo "luôn bị 401".

Khi cần logic phân quyền phức tạp hơn kiểm tra JWT (tra quyền trong database, token không phải JWT), dùng **Lambda authorizer**: một function nhận token hoặc header, trả về cho phép hay từ chối, và kết quả có thể được cache theo token trong một khoảng thời gian.

#### 5. Throttling

Stage đặt `rate_limit = 5` và `burst_limit = 10`. API Gateway dùng thuật toán **token bucket**: thùng chứa tối đa 10 token, mỗi giây được thêm 5 token, mỗi request lấy một token; hết token thì request nhận 429. Gửi 60 request, 20 request song song:

```text
$ seq 60 | xargs -P 20 -I{} curl -s -o /dev/null -w "%{http_code}\n" $HTTP/api/info | sort | uniq -c
  39 200
  19 429
   2 503
$ curl -s -i $HTTP/api/info | grep -E "^HTTP|^\{"     # gửi ngay sau loạt trên
HTTP/2 429 
{"message":"Too Many Requests"}
```

Có hai loại lỗi khác nhau:

- **429 Too Many Requests**: API Gateway từ chối vì vượt giới hạn của stage. Lambda không được gọi.
- **503 Service Unavailable**: API Gateway đã gọi Lambda, nhưng Lambda từ chối vì tài khoản lab chỉ có concurrency 10 (Bài 42). Metric `Throttles` của `todo-api` ghi nhận 2 lần trong phút đó.

Access log phân biệt rõ hai trường hợp:

```text
{"authorizerError":"-","error":"Service Unavailable","integrationLatency":"12","ip":"14.191.x.x","latency":"14","requestId":"IX6yggIHyQ0EMVg=","routeKey":"GET /api/info","status":"503"}
{"authorizerError":"-","error":"Too Many Requests","integrationLatency":"-","ip":"14.191.x.x","latency":"1","requestId":"IX6yigWcyQ0EMyg=","routeKey":"GET /api/info","status":"429"}
```

Dòng 503 có `integrationLatency: 12` (đã gọi integration), dòng 429 có `-`. Throttling ở API Gateway là cách bảo vệ backend: đặt giới hạn thấp hơn khả năng của Lambda và database, để request thừa bị từ chối nhanh và rẻ ở cửa ngoài, thay vì làm quá tải phía sau. Client nhận 429 nên retry với thời gian chờ tăng dần.

Ngoài giới hạn của stage, mỗi tài khoản có giới hạn 10.000 request mỗi giây (burst 5.000) cho mọi API trong một Region. Có thể đặt giới hạn riêng cho từng route bằng `route_settings`.

#### 6. REST API với API key và usage plan

##### 6.1. Cấu hình

Giả sử một đối tác cần gọi API todo từ hệ thống của họ, và mỗi đối tác chỉ được gọi một số lần mỗi ngày. Đó là việc của **usage plan**, chỉ có ở REST API. File `infra/apigw/rest.tf`:

```hcl
resource "aws_api_gateway_resource" "proxy" {
  rest_api_id = aws_api_gateway_rest_api.rest.id
  parent_id   = aws_api_gateway_rest_api.rest.root_resource_id
  path_part   = "{proxy+}"
}

resource "aws_api_gateway_method" "proxy" {
  rest_api_id      = aws_api_gateway_rest_api.rest.id
  resource_id      = aws_api_gateway_resource.proxy.id
  http_method      = "ANY"
  authorization    = "NONE"
  api_key_required = true # request phải có header x-api-key hợp lệ
}

# REST API luôn gửi event dạng payload 1.0 cho Lambda proxy
resource "aws_api_gateway_integration" "proxy" {
  rest_api_id             = aws_api_gateway_rest_api.rest.id
  resource_id             = aws_api_gateway_resource.proxy.id
  http_method             = aws_api_gateway_method.proxy.http_method
  type                    = "AWS_PROXY"
  integration_http_method = "POST"
  uri                     = data.aws_lambda_alias.live.invoke_arn
}

# REST API không tự deploy: mỗi thay đổi cần một deployment mới, gắn vào stage
resource "aws_api_gateway_deployment" "rest" {
  rest_api_id = aws_api_gateway_rest_api.rest.id
  triggers = {
    redeploy = sha1(jsonencode([aws_api_gateway_resource.proxy, aws_api_gateway_method.proxy, aws_api_gateway_integration.proxy]))
  }
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_api_gateway_stage" "v1" {
  rest_api_id   = aws_api_gateway_rest_api.rest.id
  deployment_id = aws_api_gateway_deployment.rest.id
  stage_name    = "v1"
}

# Usage plan: mỗi API key được 1 request/giây (dồn tối đa 2) và 50 request mỗi ngày
resource "aws_api_gateway_usage_plan" "partner" {
  name = "todo-partner"
  api_stages {
    api_id = aws_api_gateway_rest_api.rest.id
    stage  = aws_api_gateway_stage.v1.stage_name
  }
  throttle_settings {
    rate_limit  = 1
    burst_limit = 2
  }
  quota_settings {
    limit  = 50
    period = "DAY"
  }
}

resource "aws_api_gateway_api_key" "partner_a" {
  name = "partner-a"
}

resource "aws_api_gateway_usage_plan_key" "partner_a" {
  key_id        = aws_api_gateway_api_key.partner_a.id
  key_type      = "API_KEY"
  usage_plan_id = aws_api_gateway_usage_plan.partner.id
}

```

Khác biệt với HTTP API thể hiện ngay trong code:

- REST API xây theo cây **resource**: `/`, rồi `{proxy+}` bắt mọi đường dẫn bên dưới; mỗi resource có **method**, mỗi method có **integration**.
- Integration với Lambda luôn dùng `integration_http_method = "POST"` (API Gateway gọi Lambda bằng POST, bất kể method của client) và payload 1.0.
- Không có `auto_deploy`: mỗi thay đổi cần một **deployment** mới gắn vào stage. Thiếu bước này, sửa API trong console hay Terraform không có tác dụng, một lỗi rất hay gặp.

![Usage plan todo-partner: rate 1 request mỗi giây, burst 2, quota 50 request mỗi ngày, gắn với stage v1 của todo-rest](/assets/images/post_372/console-02-usage-plan.jpg)

##### 6.2. Gọi thử

```text
$ curl -s -i $REST/api/info | grep -E "^HTTP|^x-amzn-ErrorType|^\{"
HTTP/2 403 
x-amzn-errortype: ForbiddenException
{"message":"Forbidden"}
$ KEY=$(aws apigateway get-api-key --api-key $KEY_ID --include-value --query value --output text)
$ curl -s $REST/api/info -H "x-api-key: $KEY" | jq -c .
{"version":"l5","function":"todo-api","function_version":"7","memory_mb":256,"env_age_s":37.4,"invocations_in_env":7,"payload_version":"1.0","stage":"v1","owner":"public"}
$ seq 10 | xargs -P 10 -I{} curl -s -o /dev/null -w "%{http_code}\n" $REST/api/info -H "x-api-key: $KEY" | sort | uniq -c
  10 200
$ curl -s -i $REST/api/info -H "x-api-key: $KEY" | grep -E "^HTTP|^\{"     # gửi ngay sau loạt trên
HTTP/2 429 
{"message":"Too Many Requests"}
$ seq 10 | xargs -P 10 -I{} curl -s -o /dev/null -w "%{http_code}\n" $REST/api/info -H "x-api-key: $KEY" | sort | uniq -c
   8 200
   2 429
```

- Không có header `x-api-key`: **403 Forbidden**, không phải 401.
- Có API key: request tới Lambda với `payload_version: "1.0"` và `stage: "v1"`. Handler đọc được vì đã xử lý cả `httpMethod`, `path` của payload 1.0.
- Usage plan đặt rate 1 và burst 2, nhưng lần gửi 10 request song song đầu tiên, cả 10 đều thành công; lần thứ hai, 8 thành công. AWS ghi rõ throttling và quota của usage plan được áp dụng theo kiểu "best effort", không phải giới hạn chính xác. Không dùng usage plan làm cơ chế bảo mật hay để tính tiền chính xác tới từng request.

Gửi tuần tự, mỗi request cách nhau 1,2 giây, cho tới khi hết quota:

```text
$ for i in $(seq 40); do curl -s -o /dev/null -w "%{http_code}\n" $REST/api/info -H "x-api-key: $KEY"; sleep 1.2; done | uniq -c
   4 200
   1 429
  10 200
   2 429
   7 200
   1 429
   3 200
   1 429
   3 200
   1 429
   1 200
   6 429
$ curl -s -i $REST/api/info -H "x-api-key: $KEY" | grep -E "^HTTP|^\{"
HTTP/2 429 
{"message":"Limit Exceeded"}
$ aws apigateway get-usage --usage-plan-id $PLAN_ID --key-id $KEY_ID --start-date 2026-12-14 --end-date 2026-12-14 --query items
{
    "<key-id>": [
        [
            50,
            0
        ]
    ]
}
```

Vẫn có vài 429 xen kẽ dù gửi chậm hơn 1 request mỗi giây (thời gian của chính request cũng tính vào khoảng cách). Sau 50 request thành công trong ngày, mọi request nhận **429 `Limit Exceeded`**, khác với `Too Many Requests` của throttling. `get-usage` xác nhận đã dùng 50, còn 0. Quota được đặt lại vào đầu ngày theo giờ UTC.

API key không phải cơ chế xác thực: nó được gửi dạng chữ trong header, dễ lộ, và không cho biết người dùng nào đang gọi. Dùng API key để **đếm và giới hạn** theo khách hàng, kết hợp với IAM, Cognito hoặc Lambda authorizer để xác thực.

##### 6.3. Những tính năng khác chỉ REST API có

- **Cache response** theo stage (0,5 GB tới 237 GB, tính tiền theo giờ), TTL mặc định 300 giây, có thể tắt theo method.
- **Request validation**: kiểm tra body theo JSON schema, tham số bắt buộc, trước khi gọi backend.
- **Mapping template** (VTL): đổi dạng request, response, hoặc gọi thẳng một dịch vụ AWS (DynamoDB, SQS, Step Functions) không cần Lambda.
- **Loại endpoint**: *regional* (lab này), *edge-optimized* (đi qua mạng CloudFront, cho client ở nhiều châu lục), *private* (chỉ gọi được từ VPC qua interface endpoint `execute-api`).
- **Resource policy**: giới hạn ai gọi được API theo IP, VPC, VPC endpoint, tài khoản.
- **AWS WAF** gắn trực tiếp vào stage.

#### 7. Custom domain

##### 7.1. Cấu hình

URL `https://<http-id>.execute-api...` khó nhớ và đổi khi tạo lại API. File `infra/apigw/domain.tf` gắn `api.example.com`, bật bằng biến `custom_domain = true`:

```hcl
resource "aws_acm_certificate" "api" {
  count             = var.custom_domain ? 1 : 0
  domain_name       = "api.${var.domain}"
  validation_method = "DNS"
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_apigatewayv2_domain_name" "api" {
  count       = var.custom_domain ? 1 : 0
  domain_name = "api.${var.domain}"
  domain_name_configuration {
    certificate_arn = aws_acm_certificate_validation.api[0].certificate_arn
    endpoint_type   = "REGIONAL"
    security_policy = "TLS_1_2"
  }
}

resource "aws_apigatewayv2_api_mapping" "http" {
  count       = var.custom_domain ? 1 : 0
  api_id      = aws_apigatewayv2_api.http.id
  domain_name = aws_apigatewayv2_domain_name.api[0].id
  stage       = aws_apigatewayv2_stage.default.id
}

resource "aws_route53_record" "api" {
  count   = var.custom_domain ? 1 : 0
  zone_id = data.aws_route53_zone.main.zone_id
  name    = "api.${var.domain}"
  type    = "A"
  alias {
    name                   = aws_apigatewayv2_domain_name.api[0].domain_name_configuration[0].target_domain_name
    zone_id                = aws_apigatewayv2_domain_name.api[0].domain_name_configuration[0].hosted_zone_id
    evaluate_target_health = false
  }
}
```

Chứng chỉ của **regional** custom domain phải ở cùng Region với API. Chứng chỉ của **edge-optimized** custom domain phải ở `us-east-1`, giống CloudFront ở Bài 26, vì domain đó thực chất là một CloudFront distribution do API Gateway quản lý. **API mapping** quyết định đường dẫn nào của domain đi tới API và stage nào: một domain có thể phục vụ nhiều API, ví dụ `api.example.com/v1` tới REST API và `api.example.com/v2` tới HTTP API.

```text
$ terraform -chdir=infra/apigw apply
aws_acm_certificate.api[0]: Creation complete after 8s 
aws_route53_record.api_cert["api.example.com"]: Creation complete after 34s 
aws_acm_certificate_validation.api[0]: Creation complete after 1s 
aws_apigatewayv2_domain_name.api[0]: Creation complete after 2s 
aws_apigatewayv2_api_mapping.http[0]: Creation complete after 0s 
aws_route53_record.api[0]: Creation complete after 32s 
Apply complete! Resources: 7 added, 1 changed, 1 destroyed.
```

Toàn bộ mất khoảng 1 phút 20 giây: ACM xác minh tên miền qua bản ghi CNAME (Bài 22) nhanh vì hosted zone nằm ngay trong Route 53. Cùng lần apply, deployment của REST API bị tạo lại dù tôi không sửa REST API: `triggers` băm toàn bộ thuộc tính của ba resource, gồm cả những thuộc tính chỉ biết sau lần apply đầu, nên giá trị băm đổi ở lần plan sau. Việc này không gây lỗi, nhưng nên băm danh sách `.id` của các resource để deployment chỉ được tạo lại khi API thật sự đổi.

##### 7.2. Kiểm tra

```text
$ dig +short api.example.com
13.228.x.x
47.130.x.x
$ curl -s https://api.example.com/api/info | jq -c "{version, function_version, stage}"
{"version":"l5","function_version":"7","stage":"$default"}
$ curl -s https://api.example.com/api/todos -H "Authorization: Bearer $ID_LAN" | jq -c ".[] | {title}"
{"title":"Đọc tài liệu API Gateway"}
$ curl -sv https://api.example.com/api/info -o /dev/null 2>&1 | grep -E "subject:|issuer:|expire date"
subject: CN=api.example.com
expire date: Jun 30 11:51:14 2027 GMT
issuer: C=US; O=Amazon; CN=Amazon RSA 2048 S22
```

Tên `api.example.com` trỏ (bằng bản ghi alias) tới các IP của API Gateway, chứng chỉ do Amazon cấp cho đúng tên đó, và API trả lời như qua URL gốc. Khi đã dùng custom domain, có thể tắt URL `execute-api` mặc định (`disable_execute_api_endpoint = true`) để mọi client phải đi qua tên miền, nơi có thể đặt WAF hay đổi API phía sau mà client không biết.

##### 7.3. CORS

Frontend ở `https://todo.example.com` (Bài 26) gọi API ở `https://api.example.com`: hai origin khác nhau. Trước khi gửi `POST` có header `Authorization`, trình duyệt gửi một request **preflight** `OPTIONS` để hỏi server có cho phép không. Với `cors_configuration` ở mục 2, API Gateway tự trả lời preflight, không gọi Lambda:

```text
$ curl -s -i -X OPTIONS https://api.example.com/api/todos -H "Origin: https://todo.example.com" \
    -H "Access-Control-Request-Method: POST" -H "Access-Control-Request-Headers: authorization,content-type" | grep -iE "^HTTP|^access-control"
HTTP/2 204 
access-control-allow-origin: https://todo.example.com
access-control-allow-methods: GET,OPTIONS,POST
access-control-allow-headers: authorization,content-type
access-control-max-age: 3600
$ curl -s -i -X OPTIONS https://api.example.com/api/todos -H "Origin: https://evil.example.net" \
    -H "Access-Control-Request-Method: POST" | grep -iE "^HTTP|^access-control"
HTTP/2 204 
```

Origin được phép nhận đủ các header `access-control-allow-*`. Origin lạ vẫn nhận 204 nhưng không có header nào, và trình duyệt sẽ chặn request thật. CORS là quy tắc của trình duyệt, không phải cơ chế bảo mật của server: `curl` hay một server khác vẫn gọi API bình thường. Bảo vệ API là việc của authorizer.

![Trang CORS của HTTP API: origin được phép là https://todo.example.com, header authorization và content-type, method GET, POST, OPTIONS, max age 3600 giây](/assets/images/post_372/console-03-cors.jpg)

Khi đặt CORS ở API Gateway, API Gateway bỏ qua các header CORS do Lambda trả về: chỉ cấu hình CORS ở một chỗ.

#### 8. Kiểm tra

**Mức 1, tự kiểm tra bằng script.** `lab/apigw-43/check-43.sh` nhận tên miền và file kết quả đăng nhập:

```text
$ source lab/apigw-43/env.sh
$ bash lab/apigw-43/check-43.sh example.com tok-lan.json
PASS  1. HTTP API gọi Lambda với payload 2.0
PASS  2. /api/todos không có token: 401
PASS  3. /api/todos có ID token hợp lệ: 200
PASS  4. REST API không có API key: 403
PASS  5. custom domain https://api.example.com trả 200
PASS  6. alias live cho phép API Gateway gọi (2 statement: HTTP và REST)
Kết quả: 6 PASS, 0 FAIL
```

Kiểm tra số 3 cần ID token còn hạn (1 giờ); đăng nhập lại nếu nó thất bại.

**Mức 2, tự làm lại.** Thêm route `DELETE /api/todos/{id}` có authorizer và viết phần xử lý trong handler. Đặt `route_settings` cho `POST /api/todos` với rate 1 request mỗi giây, rồi kiểm tra route khác không bị ảnh hưởng.

**Mức 3, trả lời không cần console.** Vì sao request không có token vào route có JWT authorizer không làm tăng metric `Invocations` của Lambda? Một khách hàng báo bị 429 với thông báo `Limit Exceeded`, khách khác bị 429 `Too Many Requests`: khác nhau thế nào? Muốn API chỉ gọi được từ trong VPC thì chọn loại API và endpoint nào?

#### 9. Dọn tài nguyên

Bài 44 dùng tiếp HTTP API, Cognito và `todo-api`, nên giữ nguyên. API Gateway, Cognito (dưới 10.000 người dùng hoạt động mỗi tháng) và chứng chỉ ACM không tính phí theo giờ; chỉ request mới tính tiền. Nếu dừng ở bài này:

```text
$ terraform -chdir=infra/apigw destroy
$ terraform -chdir=infra/auth destroy
```

Xoá `infra/apigw` trước, vì nó đọc state của `infra/auth`. Chứng chỉ ACM và bản ghi CNAME xác minh được xoá cùng stack.

#### Tóm tắt

- API Gateway đứng trước backend để định tuyến, xác thực, giới hạn tốc độ, ghi log và gắn tên miền. HTTP API rẻ hơn khoảng ba lần và đủ cho phần lớn API; REST API có thêm API key, usage plan, cache, request validation, mapping template, WAF, private và edge-optimized endpoint.
- Integration nên gọi alias của Lambda; Lambda cần resource-based policy cho phép `apigateway.amazonaws.com` gọi alias đó.
- JWT authorizer của HTTP API kiểm tra chữ ký, issuer, hạn dùng và audience (`aud` của ID token hoặc `client_id` của access token), rồi đưa claims vào event. Request bị từ chối không tới Lambda. Route không gắn authorizer không đọc token.
- Throttling theo token bucket với rate và burst; vượt giới hạn trả 429 mà không gọi backend. 503 nghĩa là backend (ở đây là Lambda bị throttle) từ chối. Access log với `integrationLatency` và `authorizerError` cho biết request dừng ở đâu.
- Usage plan của REST API giới hạn tốc độ và quota theo API key, theo kiểu best effort; thiếu key trả 403, hết quota trả 429 `Limit Exceeded`. API key dùng để đếm, không dùng để xác thực.
- Custom domain regional dùng chứng chỉ ACM cùng Region, edge-optimized dùng chứng chỉ ở us-east-1; API mapping nối domain với API và stage; bản ghi alias trong Route 53 trỏ domain tới API Gateway.
- CORS do API Gateway trả lời preflight; nó chỉ là quy tắc của trình duyệt.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| API serverless, không quản lý server, trả tiền theo request | API Gateway + Lambda (+ DynamoDB) |
| Bán API cho khách hàng, mỗi khách một giới hạn request mỗi ngày | REST API, API key và usage plan |
| Giảm số lần gọi backend cho dữ liệu ít đổi | Cache của REST API (stage cache, TTL) |
| Người dùng đăng nhập bằng Cognito, API phải kiểm tra token mà không viết code | Cognito user pool authorizer (REST) hoặc JWT authorizer (HTTP API) |
| Phân quyền theo logic riêng, token của bên thứ ba | Lambda authorizer |
| API chỉ được gọi từ trong VPC | REST API private endpoint + interface VPC endpoint `execute-api` + resource policy |
| Client ở nhiều châu lục, cần giảm độ trễ | Edge-optimized endpoint (hoặc CloudFront trước regional API) |
| Custom domain cho edge-optimized API | Chứng chỉ ACM ở us-east-1 |
| Client nhận lỗi 429 | Throttling của API Gateway (stage, usage plan) hoặc giới hạn tài khoản; retry với backoff |
| Backend bị quá tải khi lưu lượng tăng đột biến | Throttling ở API Gateway, hoặc đặt SQS giữa API và worker (Bài 44) |
| Chặn SQL injection, IP xấu trước API | AWS WAF gắn vào REST API stage |
| Kết nối hai chiều thời gian thực (chat) | WebSocket API |

#### Câu hỏi ôn tập

**1.** Một công ty bán dữ liệu qua API. Khách hàng gói cơ bản được gọi 1.000 request mỗi ngày, gói cao cấp 100.000 request. Nên dùng gì?

<details markdown="1"><summary>Đáp án</summary>
REST API với hai usage plan (quota 1.000 và 100.000 request mỗi ngày, kèm rate, burst phù hợp) và một API key cho mỗi khách hàng, gắn vào usage plan tương ứng. HTTP API không có usage plan. Nên kết hợp thêm một cơ chế xác thực thật (IAM, Cognito, Lambda authorizer), vì API key chỉ dùng để nhận diện và giới hạn, và usage plan áp dụng theo kiểu best effort.
</details>

**2.** Sau khi thêm một method mới vào REST API trong console, client gọi method đó vẫn nhận lỗi như chưa có. Nguyên nhân thường gặp nhất là gì?

<details markdown="1"><summary>Đáp án</summary>
Chưa deploy. Thay đổi của REST API chỉ có hiệu lực trên một stage sau khi tạo deployment mới gắn vào stage đó (Deploy API trong console). HTTP API với `auto_deploy` không gặp vấn đề này.
</details>

**3.** Ứng dụng web dùng Cognito user pool để đăng nhập. Nhóm phát triển muốn API trên API Gateway từ chối mọi request không có token hợp lệ trước khi gọi Lambda, mà không viết code kiểm tra token. Làm thế nào?

<details markdown="1"><summary>Đáp án</summary>
Gắn authorizer dùng user pool cho các route cần đăng nhập: JWT authorizer với issuer là user pool và audience là app client id (HTTP API), hoặc Cognito user pool authorizer (REST API). API Gateway kiểm tra chữ ký, hạn dùng, issuer, audience và trả 401 khi không hợp lệ; Lambda chỉ nhận request đã xác thực và đọc claims trong event. Lambda authorizer cũng làm được nhưng phải viết code.
</details>

**4.** Một API trên API Gateway và Lambda nhận nhiều lỗi 429 vào giờ cao điểm. Metric `Throttles` của Lambda bằng 0. Nguyên nhân có thể là gì?

<details markdown="1"><summary>Đáp án</summary>
Request bị throttle ở API Gateway, trước khi tới Lambda: giới hạn rate, burst của stage hay route, của usage plan, hoặc giới hạn 10.000 request mỗi giây của tài khoản trong Region. Khi Lambda throttle, API Gateway trả lỗi 5xx (như 503 trong lab), và metric `Throttles` của Lambda tăng. Xem access log: dòng 429 có `integrationLatency` là `-`.
</details>

**5.** Công ty muốn API regional của mình dùng tên `api.example.com` với HTTPS. Chứng chỉ ACM nên tạo ở Region nào, và cần bản ghi DNS gì?

<details markdown="1"><summary>Đáp án</summary>
Chứng chỉ ở cùng Region với API (với edge-optimized API thì ở us-east-1). Tạo custom domain trong API Gateway với chứng chỉ đó, tạo API mapping tới API và stage, rồi tạo bản ghi alias (A) trong Route 53 trỏ `api.example.com` tới tên miền đích mà API Gateway cấp cho custom domain (với DNS khác Route 53 thì dùng CNAME). Cần thêm bản ghi CNAME để ACM xác minh quyền sở hữu tên miền.
</details>

Bài 44 dùng SQS để tách việc chậm ra khỏi request: API ghi todo xong trả lời ngay, một worker đọc hàng đợi và gửi email qua SES, với visibility timeout, DLQ và hàng đợi FIFO.
