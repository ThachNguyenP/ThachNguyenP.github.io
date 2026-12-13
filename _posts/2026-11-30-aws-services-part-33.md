---
layout: post
title:  "256. AWS cho backend developer (Bài 33: DynamoDB phần 2: Streams, TTL, transaction, backup và PITR, DAX, Global Tables)."
date:   2026-11-30 13:20:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, DynamoDB, DynamoDB Streams, DAX, Global Tables, PITR, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 33
---
Bài 32 đã chuyển todo API sang DynamoDB: bảng `todos` với partition key `owner`, sort key `todo_id`, một LSI và một GSI. Bảng đó đủ cho việc đọc ghi hằng ngày. Nhưng một hệ thống thật còn cần thêm vài thứ: biết khi nào dữ liệu thay đổi để làm việc khác (gửi thông báo, cập nhật thống kê), tự xoá dữ liệu cũ, ghi nhiều item cùng lúc mà không bị lệch, khôi phục khi lỡ xoá nhầm, đọc nhanh hơn nữa khi tải cao, và phục vụ người dùng ở nhiều region.

DynamoDB có sẵn một tính năng cho mỗi nhu cầu đó. Bài này bật và thử từng cái trên chính bảng `todos`: **Streams** ghi lại mọi thay đổi, **TTL** tự xoá item hết hạn, **transaction** ghi nhiều item theo kiểu tất cả hoặc không gì cả, **backup** và **point-in-time recovery** để khôi phục, **DAX** làm cache đặt trước bảng, và **Global Tables** chép bảng sang region khác.

> **Trong bài này**
> - **Bạn sẽ làm được:** bật Streams và đọc bản ghi thay đổi; dùng TTL để tự xoá item và lọc item đã hết hạn; ghi nhiều item bằng transaction và đọc lý do khi transaction bị huỷ; tạo backup, khôi phục bảng về một thời điểm bằng PITR và chép dữ liệu về; dựng DAX bằng Terraform, đo độ trễ và thấy lúc nào DAX trả dữ liệu cũ; thêm replica ở Tokyo, đo độ trễ chép và xem cách DynamoDB xử lý hai lần ghi cùng lúc.
> - **Thời gian:** khoảng 2 giờ. Phần chờ lâu nhất là tạo cluster DAX (khoảng 7 phút) và replica ở Tokyo.
> - **Chi phí:** DAX `dax.t3.small` 0,061 USD mỗi node-giờ ở Singapore, tính cả giờ lẻ. PITR 0,228 USD mỗi GB-tháng, backup on-demand 0,114 USD mỗi GB-tháng, khôi phục 0,171 USD mỗi GB; bảng lab chỉ vài trăm KB nên gần như 0. Replica ở Tokyo tính thêm tiền lưu trữ ở Tokyo và tiền ghi chép sang (0,715 USD mỗi triệu lần ghi). ALB và hai máy app từ Bài 32 khoảng 0,05 USD mỗi giờ.
> - **Cần có:** bảng `todos`, gateway endpoint, stack `infra/asg` và `infra/web` của Bài 32 đang chạy.
> - **Đề thi SAA-C03:** thuộc D2 (độ bền và khả năng phục hồi) và D3 (hiệu năng). Đề hay hỏi: xử lý sự kiện khi item thay đổi, xoá dữ liệu cũ không tốn capacity, DAX hay ElastiCache, khôi phục bảng bị xoá nhầm, bảng đọc ghi được ở nhiều region.

> **Thuật ngữ trong bài**
> - **Stream record**: một bản ghi trong DynamoDB Streams, mô tả một lần item bị thêm, sửa hoặc xoá.
> - **Shard**: một phần của stream. Các bản ghi của cùng một item luôn nằm trong cùng shard và theo đúng thứ tự.
> - **TTL** (time to live): thời điểm hết hạn của item, lưu trong một attribute kiểu số.
> - **Transaction**: nhóm thao tác trên nhiều item, hoặc thành công hết, hoặc không thao tác nào có hiệu lực.
> - **PITR** (point-in-time recovery): DynamoDB tự sao lưu liên tục, cho phép khôi phục bảng về bất kỳ giây nào trong khoảng thời gian bạn chọn (tối đa 35 ngày).
> - **DAX** (DynamoDB Accelerator): cluster cache trong bộ nhớ, đặt giữa app và DynamoDB, dùng cùng API với DynamoDB.
> - **Replica**: bản sao đầy đủ của bảng ở một region khác, trong một Global Table.

#### 1. Bật Streams, TTL và PITR

Ba tính năng đầu tiên là thuộc tính của bảng, bật bằng vài dòng trong `infra/dynamodb/main.tf`. Phần này giải thích ngắn từng thứ để biết ta đang bật gì, rồi apply một lần. Các mục sau đi sâu vào từng tính năng.

- **Streams**: mỗi khi một item bị thêm, sửa hoặc xoá, DynamoDB ghi một bản ghi vào stream của bảng và giữ nó 24 giờ. Chương trình khác (thường là Lambda) đọc stream để phản ứng với thay đổi. `stream_view_type` quyết định bản ghi chứa gì.
- **TTL**: chỉ định một attribute chứa thời điểm hết hạn (Unix time, đơn vị giây). Item quá hạn sẽ bị DynamoDB tự xoá sau đó, không tốn capacity ghi.
- **PITR**: DynamoDB sao lưu liên tục, cho phép khôi phục về bất kỳ giây nào trong khoảng thời gian giữ lại (mặc định 35 ngày).

Thêm vào resource `aws_dynamodb_table.todos`, ngay sau GSI:

```hcl
  # Bài 33: Streams ghi lại mọi thay đổi của item, giữ 24 giờ.
  # NEW_AND_OLD_IMAGES: mỗi bản ghi chứa item trước và sau khi đổi.
  stream_enabled   = true
  stream_view_type = "NEW_AND_OLD_IMAGES"

  # Bài 33: TTL. Item có attribute expires_at (Unix time, giây) nhỏ hơn
  # thời điểm hiện tại sẽ bị DynamoDB tự xoá, không tốn WCU.
  ttl {
    attribute_name = "expires_at"
    enabled        = true
  }

  # Bài 33: point-in-time recovery, khôi phục về bất kỳ giây nào trong 35 ngày qua.
  point_in_time_recovery {
    enabled = true
  }
```

`terraform plan` cho thấy đây là thay đổi tại chỗ (`~`), bảng không bị tạo lại, dữ liệu giữ nguyên:

```
  ~ resource "aws_dynamodb_table" "todos" {
        id                          = "todos"
        name                        = "todos"
      + stream_arn                  = (known after apply)
      ~ stream_enabled              = false -> true
      + stream_view_type            = "NEW_AND_OLD_IMAGES"
        tags                        = {
            "Name" = "todos"
        }
      ~ point_in_time_recovery {
          ~ enabled                 = false -> true
        }
      ~ ttl {
          + attribute_name = "expires_at"
          ~ enabled        = false -> true
        }
    }
Plan: 0 to add, 1 to change, 0 to destroy.
```

Apply xong sau 7 giây (`Modifications complete after 7s`). Bảng vẫn phục vụ đọc ghi bình thường trong lúc đổi.

#### 2. DynamoDB Streams

##### 2.1. Stream chứa gì

Hãy hình dung app muốn gửi email khi một todo được đánh dấu xong, hoặc muốn giữ một bảng thống kê luôn khớp với bảng `todos`. Cách đơn giản nhất là để code API làm thêm việc đó sau mỗi lần ghi. Nhưng như vậy API chậm hơn, và nếu bước thêm bị lỗi thì dữ liệu lệch. Streams tách hai việc ra: API chỉ ghi vào bảng, còn DynamoDB ghi lại thay đổi vào stream để một chương trình khác xử lý sau.

Một số điểm cần nắm:

- Bản ghi được giữ **24 giờ**. Chương trình đọc chậm hơn thế sẽ mất bản ghi.
- Stream chia thành nhiều **shard**. Mọi thay đổi của cùng một item nằm trong cùng shard, theo đúng thứ tự đã xảy ra. Giữa các item khác nhau thì không có thứ tự chung.
- Tài liệu AWS khuyên không để quá **hai chương trình** cùng đọc một shard; nhiều hơn có thể bị throttle.
- Đọc stream bằng API riêng (`dynamodbstreams`), không tốn capacity của bảng. Lambda đọc stream qua event source mapping là cách phổ biến nhất; phần serverless của series sẽ dùng cách này.

`stream_view_type` quyết định mỗi bản ghi mang theo những gì:

| View type | Bản ghi chứa gì | Khi nào dùng |
|---|---|---|
| `KEYS_ONLY` | Chỉ khoá của item | Chương trình đọc chỉ cần biết item nào đổi, tự đọc lại item nếu cần |
| `NEW_IMAGE` | Item sau khi đổi | Đồng bộ sang nơi khác (search index, cache) |
| `OLD_IMAGE` | Item trước khi đổi | Lưu lịch sử, audit dữ liệu bị xoá |
| `NEW_AND_OLD_IMAGES` | Cả hai | So sánh trước và sau, ví dụ "todo vừa chuyển từ chưa xong sang xong"; Global Tables cũng dùng loại này |

Trên console, tab **Exports and streams** của bảng cho thấy stream đã bật, view type và ARN của stream:

![Stream của bảng todos đang bật, view type New and old images](/assets/images/post_256/console-01-stream.jpg)

##### 2.2. Ghi thử và đọc stream

Để thấy stream hoạt động, tôi thêm, sửa rồi xoá một item `s33-1` của người dùng `an` bằng CLI:

```bash
aws dynamodb put-item --table-name todos --item '{"owner":{"S":"an"},"todo_id":{"S":"s33-1"},"title":{"S":"Viết bài 33"},"done":{"BOOL":false}}'
aws dynamodb update-item --table-name todos --key '{"owner":{"S":"an"},"todo_id":{"S":"s33-1"}}' --update-expression "SET done = :t" --expression-attribute-values '{":t":{"BOOL":true}}'
aws dynamodb delete-item --table-name todos --key '{"owner":{"S":"an"},"todo_id":{"S":"s33-1"}}'
```

Rồi đọc lại stream bằng script Python dưới đây. Script lấy ARN của stream từ bảng, liệt kê các shard, đọc từ đầu mỗi shard (`TRIM_HORIZON`) và in gọn mỗi bản ghi: thời điểm, loại sự kiện, khoá, giá trị trước và sau, và ai gây ra thay đổi.

```python
"""Đọc mọi bản ghi đang có trong stream của bảng todos (từ đầu mỗi shard)
và in gọn: loại sự kiện, khoá, title/done trước và sau, ai gây ra thay đổi.
Dùng: python stream-read.py [chuỗi lọc todo_id]"""
import sys

import boto3

ddb = boto3.client("dynamodb")
streams = boto3.client("dynamodbstreams")
arn = ddb.describe_table(TableName="todos")["Table"]["LatestStreamArn"]
want = sys.argv[1] if len(sys.argv) > 1 else ""


def short(img):
    if not img:
        return "-"
    return {k: list(v.values())[0] for k, v in img.items() if k in ("title", "done", "expires_at")}


shards, kw = [], {}
while True:  # describe_stream trả shard theo trang
    desc = streams.describe_stream(StreamArn=arn, **kw)["StreamDescription"]
    shards += desc["Shards"]
    if "LastEvaluatedShardId" not in desc:
        break
    kw = {"ExclusiveStartShardId": desc["LastEvaluatedShardId"]}
print(f"{len(shards)} shard")
for sh in shards:
    it = streams.get_shard_iterator(StreamArn=arn, ShardId=sh["ShardId"],
                                    ShardIteratorType="TRIM_HORIZON")["ShardIterator"]
    empty = 0
    while it and empty < 5:
        r = streams.get_records(ShardIterator=it, Limit=1000)
        empty = 0 if r["Records"] else empty + 1
        for rec in r["Records"]:
            d = rec["dynamodb"]
            tid = d["Keys"]["todo_id"]["S"]
            if want not in tid:
                continue
            # Thay đổi do chính DynamoDB gây ra (TTL) có userIdentity; app/CLI thì không.
            uid = rec.get("userIdentity")
            who = f'{uid["Type"]}:{uid["PrincipalId"]}' if uid else "app/CLI"
            print(f'{d["ApproximateCreationDateTime"]:%H:%M:%S} {rec["eventName"]:6} '
                  f'{d["Keys"]["owner"]["S"]}/{tid} old={short(d.get("OldImage"))} '
                  f'new={short(d.get("NewImage"))} by={who}')
        # Shard còn mở thì luôn có NextShardIterator, kể cả khi đã đọc hết.
        # Một trang rỗng chưa chắc là hết bản ghi, nên chỉ dừng sau 5 trang rỗng liên tiếp.
        it = r.get("NextShardIterator")
```

Hai chỗ trong script đến từ lỗi tôi gặp khi viết bản đầu. Bản đầu dừng đọc shard ngay khi gặp một trang rỗng, và bỏ sót bản ghi đến sau đó; `get_records` có thể trả trang rỗng dù shard vẫn còn bản ghi phía sau. Bản đầu cũng đọc `principalId` viết thường, trong khi API trả `PrincipalId`.

```
$ python stream-read.py s33
4 shard
23:13:21 INSERT an/s33-1 old=- new={'done': False, 'title': 'Viết bài 33'} by=app/CLI
23:13:21 MODIFY an/s33-1 old={'done': False, 'title': 'Viết bài 33'} new={'done': True, 'title': 'Viết bài 33'} by=app/CLI
23:13:21 REMOVE an/s33-1 old={'done': True, 'title': 'Viết bài 33'} new=- by=app/CLI
```

Ba lệnh CLI thành ba bản ghi `INSERT`, `MODIFY`, `REMOVE`, đúng thứ tự. Nhờ `NEW_AND_OLD_IMAGES`, bản ghi `MODIFY` cho thấy `done` đổi từ `False` sang `True`: chương trình đọc stream biết ngay todo vừa được đánh dấu xong mà không phải đọc lại bảng. Bản ghi `REMOVE` vẫn giữ nội dung item trước khi xoá, hữu ích khi cần lưu lịch sử. Stream của bảng lab có 4 shard; DynamoDB tự quyết định số shard và tách gộp shard theo thời gian, chương trình đọc phải đọc hết các shard.

#### 3. TTL: tự xoá item hết hạn

##### 3.1. TTL hoạt động thế nào

Nhiều dữ liệu chỉ có ích trong một thời gian: session đăng nhập, mã xác thực gửi qua email, log tạm, todo trong thùng rác. Không có TTL, ta phải viết job định kỳ Scan bảng rồi xoá từng item, vừa tốn RCU cho Scan vừa tốn WCU cho việc xoá. TTL giao việc đó cho DynamoDB:

- Chọn một attribute làm mốc hết hạn, ở đây là `expires_at`. Giá trị phải là kiểu **Number**, tính bằng **Unix time theo giây**. Item không có attribute này, hoặc có nhưng không phải Number, không bao giờ bị TTL xoá.
- Một tiến trình nền của DynamoDB tìm item đã quá hạn và xoá chúng. Tài liệu AWS chỉ hứa xoá "thường trong vòng vài ngày" sau khi hết hạn, không hứa xoá đúng giờ.
- Lần xoá do TTL **không tốn WCU** và vẫn đi vào stream, đánh dấu là do dịch vụ xoá chứ không phải người dùng.
- Trong khoảng giữa lúc hết hạn và lúc bị xoá, item vẫn đọc được bình thường. App cần tự lọc nếu không muốn trả item đã hết hạn.

Trên console, phần **Time to Live (TTL)** ở tab Settings cho thấy TTL đang bật với attribute `expires_at`:

![TTL đang bật trên bảng todos, attribute expires_at](/assets/images/post_256/console-03-ttl.jpg)

##### 3.2. Thử với ba item hết hạn sau một phút

Tôi ghi ba item `ttl33-1` tới `ttl33-3`, mỗi item có `expires_at` bằng thời điểm hiện tại cộng 60 giây:

```bash
EXP=$(( $(date +%s) + 60 ))
for n in 1 2 3; do
  aws dynamodb put-item --table-name todos --item "{\"owner\":{\"S\":\"an\"},\"todo_id\":{\"S\":\"ttl33-$n\"},\"title\":{\"S\":\"Hết hạn sau 1 phút\"},\"expires_at\":{\"N\":\"$EXP\"}}"
done
```

Giá trị `EXP` là 1797178460, tức 23:14:20. Một script nhỏ cứ 30 giây lại GetItem ba item này và in xem còn bao nhiêu item, đã quá hạn bao lâu:

```
23:13:37 còn 3 item (đã quá hạn -43 giây)
23:14:09 còn 3 item (đã quá hạn -11 giây)
23:14:40 còn 3 item (đã quá hạn 20 giây)
...
23:26:08 còn 3 item (đã quá hạn 708 giây)
23:26:39 còn 3 item (đã quá hạn 739 giây)
23:27:10 còn 0 item (đã quá hạn 770 giây)
```

Suốt khoảng 12 phút sau khi hết hạn, GetItem vẫn trả đủ ba item. Rồi trong khoảng 23:26:39 tới 23:27:10, cả ba biến mất. Lần này DynamoDB xoá sau khoảng 12 phút; con số đó chỉ là một lần đo, không phải cam kết. Với dữ liệu mà việc hết hạn có ý nghĩa nghiệp vụ (mã xác thực, session), đừng dựa vào thời điểm TTL xoá, hãy kiểm tra `expires_at` khi đọc.

Stream ghi lại lúc xoá, và cho biết ai xoá:

```
$ python stream-read.py ttl33
4 shard
23:13:22 INSERT an/ttl33-1 old=- new={'expires_at': '1797178460', 'title': 'Hết hạn sau 1 phút'} by=app/CLI
23:13:22 INSERT an/ttl33-2 old=- new={'expires_at': '1797178460', 'title': 'Hết hạn sau 1 phút'} by=app/CLI
23:13:23 INSERT an/ttl33-3 old=- new={'expires_at': '1797178460', 'title': 'Hết hạn sau 1 phút'} by=app/CLI
23:26:49 REMOVE an/ttl33-1 old={'expires_at': '1797178460', 'title': 'Hết hạn sau 1 phút'} new=- by=Service:dynamodb.amazonaws.com
23:26:49 REMOVE an/ttl33-2 old={'expires_at': '1797178460', 'title': 'Hết hạn sau 1 phút'} new=- by=Service:dynamodb.amazonaws.com
23:26:49 REMOVE an/ttl33-3 old={'expires_at': '1797178460', 'title': 'Hết hạn sau 1 phút'} new=- by=Service:dynamodb.amazonaws.com
```

Ba bản ghi `REMOVE` lúc 23:26:49 có `userIdentity` là `Service:dynamodb.amazonaws.com`, khác với lần xoá bằng CLI ở mục 2.2 (không có `userIdentity`). Đây là cách chương trình đọc stream phân biệt "người dùng xoá" với "hết hạn": ví dụ chỉ chép item hết hạn sang S3 để lưu trữ lâu dài, còn item người dùng tự xoá thì bỏ qua. Bản ghi `REMOVE` vẫn mang `OldImage`, nên nội dung item không mất.

##### 3.3. Lọc item đã hết hạn khi đọc

Vì item hết hạn vẫn đọc được cho tới khi bị xoá, câu Query của app nên thêm một FilterExpression: giữ item không có `expires_at`, hoặc có nhưng chưa tới hạn.

```bash
NOW=$(date +%s)
aws dynamodb query --table-name todos \
  --key-condition-expression "#o = :o" \
  --filter-expression "attribute_not_exists(expires_at) OR expires_at > :now" \
  --expression-attribute-names '{"#o":"owner"}' \
  --expression-attribute-values "{\":o\":{\"S\":\"an\"},\":now\":{\"N\":\"$NOW\"}}" \
  --query "{Items:Items[].todo_id.S,Count:Count,ScannedCount:ScannedCount}"
```

Như đã thấy ở Bài 32, filter chạy sau khi đọc: item hết hạn vẫn bị tính RCU, chỉ không được trả về. Lúc tôi chạy lệnh này (23:27:14), TTL vừa xoá xong ba item nên kết quả chỉ còn các item khác của `an`:

```
{
    "Items": [
        "#stats",
        "0001",
        "0002",
        "0003",
        "0004",
        "tx33-1"
    ],
    "Count": 6,
    "ScannedCount": 6
}
```

`#stats` và `tx33-1` là hai item của mục tiếp theo.

#### 4. Transaction: ghi nhiều item, tất cả hoặc không gì cả

##### 4.1. Khi nào cần transaction

Giả sử mỗi người dùng có một item `#stats` đếm số todo chưa xong, để trang chủ hiện con số mà không phải Query mọi todo. Khi thêm một todo, app phải làm hai việc: ghi todo mới và tăng `open_count`. Nếu làm bằng hai lệnh riêng, lệnh đầu thành công còn lệnh sau lỗi (mất mạng, app bị dừng giữa chừng), con số sẽ lệch. Hoặc app gửi lại request, todo không bị ghi đôi (nhờ điều kiện) nhưng `open_count` lại tăng hai lần.

`TransactWriteItems` gom các thao tác thành một khối: hoặc tất cả có hiệu lực, hoặc không thao tác nào có hiệu lực. Những điểm cần nhớ:

- Tối đa **100 item** và tổng **4 MB** trong một transaction.
- Các item có thể ở nhiều bảng, nhưng phải cùng account và cùng region.
- Mỗi item tốn **gấp đôi** capacity so với thao tác thường, vì DynamoDB làm hai bước (chuẩn bị và commit).
- Có thể truyền `ClientRequestToken` để gửi lại an toàn: trong 10 phút, cùng token thì DynamoDB không thực hiện lần nữa.
- Không có phí bật transaction; bạn chỉ trả cho capacity đã dùng.

##### 4.2. Thử transaction

File `tx-add.json` chứa hai thao tác: Put todo `tx33-1` với điều kiện item chưa tồn tại, và Update `#stats` tăng `open_count` thêm 1. `ADD` trên attribute chưa có sẽ tạo nó với giá trị 1.

```json
[
  {
    "Put": {
      "TableName": "todos",
      "Item": {
        "owner": {"S": "an"},
        "todo_id": {"S": "tx33-1"},
        "title": {"S": "Ghi bằng transaction"},
        "done": {"BOOL": false}
      },
      "ConditionExpression": "attribute_not_exists(todo_id)"
    }
  },
  {
    "Update": {
      "TableName": "todos",
      "Key": {"owner": {"S": "an"}, "todo_id": {"S": "#stats"}},
      "UpdateExpression": "ADD open_count :one",
      "ExpressionAttributeValues": {":one": {"N": "1"}}
    }
  }
]
```

Lần chạy đầu:

```
$ aws dynamodb transact-write-items --transact-items file://tx-add.json --return-consumed-capacity TOTAL
{
    "ConsumedCapacity": [
        {
            "TableName": "todos",
            "CapacityUnits": 4.0,
            "WriteCapacityUnits": 4.0
        }
    ]
}

$ aws dynamodb get-item --table-name todos --key '{"owner":{"S":"an"},"todo_id":{"S":"#stats"}}' --query Item.open_count
{
    "N": "1"
}
```

Hai item, mỗi item dưới 1 KB, ghi thường sẽ tốn 2 WCU; transaction tốn 4 WCU, đúng gấp đôi. `open_count` lên 1.

Giờ chạy lại đúng file đó, giống như app gửi lại request:

```
$ aws dynamodb transact-write-items --transact-items file://tx-add.json   # chạy lại: tx33-1 đã có

aws: [ERROR]: An error occurred (TransactionCanceledException) when calling the TransactWriteItems operation: Transaction cancelled, please refer cancellation reasons for specific reasons [ConditionalCheckFailed, None]

Additional error details:
CancellationReasons: <complex value>
Use "--cli-error-format json" or another error format to see the full details.

$ aws dynamodb get-item --table-name todos --key '{"owner":{"S":"an"},"todo_id":{"S":"#stats"}}' --query Item.open_count
{
    "N": "1"
}
```

Điều kiện của thao tác Put không thoả (`tx33-1` đã có), nên cả transaction bị huỷ: thao tác Update, dù tự nó không có vấn đề gì, cũng không chạy. `open_count` vẫn là 1. Danh sách `[ConditionalCheckFailed, None]` cho biết lý do theo thứ tự thao tác: thao tác thứ nhất trượt điều kiện, thao tác thứ hai không có lỗi. Xem đầy đủ bằng `--cli-error-format json`:

```
$ aws dynamodb transact-write-items --transact-items file://tx-add.json --cli-error-format json
{
    "Message": "Transaction cancelled, please refer cancellation reasons for specific reasons [ConditionalCheckFailed, None]",
    "Code": "TransactionCanceledException",
    "CancellationReasons": [
        {
            "Code": "ConditionalCheckFailed",
            "Message": "The conditional request failed"
        },
        {
            "Code": "None"
        }
    ]
}
```

Trong code, app bắt `TransactionCanceledException` và đọc `CancellationReasons` để biết thao tác nào gây lỗi: `ConditionalCheckFailed` thường là lỗi nghiệp vụ (trả 409 cho client), còn `TransactionConflict` (một transaction khác đang sửa cùng item) thì nên thử lại.

Đọc cũng có transaction. `TransactGetItems` đọc nhiều item cùng một thời điểm, không bị xen giữa bởi lần ghi khác:

```
$ aws dynamodb transact-get-items --transact-items '[{"Get":{"TableName":"todos","Key":{"owner":{"S":"an"},"todo_id":{"S":"tx33-1"}}}},{"Get":{"TableName":"todos","Key":{"owner":{"S":"an"},"todo_id":{"S":"#stats"}}}}]' --return-consumed-capacity TOTAL --query "{Titles:Responses[].Item.title.S,Count:Responses[].Item.open_count.N,RCU:ConsumedCapacity}"
{
    "Titles": [
        "Ghi bằng transaction"
    ],
    "Count": [
        "1"
    ],
    "RCU": [
        {
            "TableName": "todos",
            "CapacityUnits": 4.0,
            "ReadCapacityUnits": 4.0
        }
    ]
}
```

Hai item, mỗi item tốn 2 RCU (gấp đôi một lần đọc strongly consistent), tổng 4 RCU. Transaction hữu ích nhưng đắt gấp đôi; chỉ dùng khi thật sự cần nhiều item khớp nhau. Với một item, `ConditionExpression` đã đủ.

#### 5. Backup và point-in-time recovery

##### 5.1. Hai cách sao lưu

DynamoDB tự chép dữ liệu sang ba AZ, nên không mất dữ liệu khi một AZ gặp sự cố. Nhưng nếu app có lỗi và xoá nhầm dữ liệu, lần xoá đó cũng được chép sang cả ba AZ. Để quay lại, cần backup.

| | Backup on-demand | Point-in-time recovery (PITR) |
|---|---|---|
| Tạo khi nào | Khi bạn gọi `create-backup` (hoặc theo lịch của AWS Backup) | Liên tục, tự động, sau khi bật |
| Khôi phục về | Đúng thời điểm tạo backup | Bất kỳ giây nào trong khoảng giữ lại (1 tới 35 ngày, mặc định 35) |
| Giữ bao lâu | Tới khi bạn xoá | Theo khoảng giữ lại đã chọn |
| Giá ở Singapore | 0,114 USD mỗi GB-tháng | 0,228 USD mỗi GB-tháng |
| Dùng khi | Giữ một bản trước lần nâng cấp lớn, giữ lâu dài theo quy định | Lưới an toàn hằng ngày trước lỗi của app và thao tác nhầm |

Cả hai không tốn capacity của bảng và không làm bảng chậm. Khôi phục luôn tạo **bảng mới**, không ghi đè lên bảng đang có. Khôi phục tính 0,171 USD mỗi GB dữ liệu.

##### 5.2. Giả lập xoá nhầm và khôi phục

Tôi ghi lại thời điểm, rồi chạy một script "lỗi" xoá hết 100 todo của người dùng `u05`:

```python
"""Giả lập một lỗi: xoá hết todo của u05."""
import boto3
from boto3.dynamodb.conditions import Key

table = boto3.resource("dynamodb").Table("todos")
items = table.query(KeyConditionExpression=Key("owner").eq("u05"),
                    ProjectionExpression="#o, todo_id",
                    ExpressionAttributeNames={"#o": "owner"})["Items"]
with table.batch_writer() as batch:
    for it in items:
        batch.delete_item(Key=it)
print(f"đã xoá {len(items)} todo của u05")
```

```
# trước khi xoá: 2026-12-13T16:14:10Z (23:14:10 giờ Việt Nam)
$ python oops-delete.py
đã xoá 100 todo của u05
$ aws dynamodb query --table-name todos --key-condition-expression "#o = :o" --expression-attribute-names '{"#o":"owner"}' --expression-attribute-values '{":o":{"S":"u05"}}' --select COUNT --query Count
0
$ aws dynamodb create-backup --table-name todos --backup-name todos-bai33 --query "BackupDetails.{Name:BackupName,Status:BackupStatus,Size:BackupSizeBytes,Type:BackupType}"
{
    "Name": "todos-bai33",
    "Status": "CREATING",
    "Size": 0,
    "Type": "USER"
}
```

Backup on-demand `todos-bai33` tạo sau khi xoá, nên nó không chứa todo của `u05`; tôi tạo nó để xem trên console và để so sánh. Muốn lấy lại dữ liệu, ta cần PITR: khôi phục về 23:14:10, trước lúc xoá.

PITR không cho khôi phục về thời điểm sát hiện tại. Mốc muộn nhất có thể khôi phục, `LatestRestorableDateTime`, thường chậm hơn hiện tại khoảng 5 phút. Script của tôi chờ cho tới khi mốc này vượt qua 23:14:10 (chờ 287 giây) rồi mới gọi lệnh khôi phục:

```
$ aws dynamodb restore-table-to-point-in-time --source-table-name todos --target-table-name todos-restored --restore-date-time 2026-12-13T16:14:10Z --query "TableDescription.{Name:TableName,Status:TableStatus,Restore:RestoreSummary}"
# bắt đầu 23:19:10
{
    "Name": "todos-restored",
    "Status": "CREATING",
    "Restore": {
        "SourceTableArn": "arn:aws:dynamodb:ap-southeast-1:111122223333:table/todos",
        "RestoreDateTime": "2026-12-13T23:14:10+07:00",
        "RestoreInProgress": true
    }
}
```

Bảng `todos-restored` chuyển sang `ACTIVE` lúc 23:23:14, sau 244 giây. Kiểm tra bảng mới:

```
$ aws dynamodb describe-table --table-name todos-restored --query "Table.{Status:TableStatus,Items:ItemCount,Restore:RestoreSummary.RestoreDateTime,Stream:StreamSpecification,Billing:BillingModeSummary.BillingMode,GSI:GlobalSecondaryIndexes[].IndexName,LSI:LocalSecondaryIndexes[].IndexName}"
{
    "Status": "ACTIVE",
    "Items": 0,
    "Restore": null,
    "Stream": null,
    "Billing": "PAY_PER_REQUEST",
    "GSI": [
        "due-owner"
    ],
    "LSI": [
        "owner-due"
    ]
}
$ aws dynamodb query --table-name todos --key-condition-expression "#o = :o" --expression-attribute-names '{"#o":"owner"}' --expression-attribute-values '{":o":{"S":"u05"}}' --select COUNT --query Count
0
$ aws dynamodb query --table-name todos-restored --key-condition-expression "#o = :o" --expression-attribute-names '{"#o":"owner"}' --expression-attribute-values '{":o":{"S":"u05"}}' --select COUNT --query Count
100
$ aws dynamodb describe-time-to-live --table-name todos-restored
{
    "TimeToLiveDescription": {
        "TimeToLiveStatus": "DISABLED"
    }
}
```

Bảng khôi phục có đủ 100 todo của `u05`, cùng khoá chính, LSI và GSI như bảng gốc. Vài điều đáng để ý:

- `ItemCount` là 0 dù bảng có dữ liệu: con số này DynamoDB chỉ cập nhật khoảng 6 giờ một lần, đừng dùng nó để kiểm tra.
- **Stream** và **TTL** không được chép sang (`Stream: null`, TTL `DISABLED`). Theo tài liệu AWS, bảng khôi phục cũng không có auto scaling, IAM policy, CloudWatch alarm, tag, deletion protection và PITR của bảng gốc. Nếu định dùng bảng khôi phục thay cho bảng gốc, phải cấu hình lại tất cả.

Cách thường dùng hơn là giữ bảng gốc và chép phần dữ liệu bị mất từ bảng khôi phục về. Script dưới đây Query 100 todo của `u05` từ `todos-restored` rồi ghi vào `todos`; `batch_writer` của boto3 tự gom 25 item mỗi lần `BatchWriteItem` và gửi lại phần chưa ghi được:

```python
"""Chép todo của u05 từ bảng đã restore về bảng todos."""
import boto3

ddb = boto3.resource("dynamodb", region_name="ap-southeast-1")
src, dst = ddb.Table("todos-restored"), ddb.Table("todos")
items, kw = [], {"KeyConditionExpression": "#o = :o", "ExpressionAttributeNames": {"#o": "owner"},
                 "ExpressionAttributeValues": {":o": "u05"}}
while True:
    page = src.query(**kw)
    items += page["Items"]
    if "LastEvaluatedKey" not in page:
        break
    kw["ExclusiveStartKey"] = page["LastEvaluatedKey"]
with dst.batch_writer() as bw:  # batch_writer tự gom 25 item mỗi BatchWriteItem và gửi lại phần chưa ghi
    for it in items:
        bw.put_item(Item=it)
print(f"Đã chép {len(items)} todo của u05 về bảng todos")
```

```
Đã chép 100 todo của u05 về bảng todos
100
```

Dòng `100` là kết quả Query đếm lại trên bảng `todos`. Sau đó xoá `todos-restored`.

Tab **Backups** của bảng trên console cho thấy PITR đang bật với khoảng giữ lại 35 ngày, mốc sớm nhất và muộn nhất có thể khôi phục, và backup on-demand `todos-bai33`:

![Tab Backups: PITR bật, recovery period 35 ngày, backup todos-bai33](/assets/images/post_256/console-02-backups.jpg)

Cỡ backup hiện `0 bytes` vì số liệu cỡ của bảng, giống `ItemCount`, chỉ được cập nhật định kỳ.

Ngoài hai cách trên còn có **AWS Backup**, dịch vụ quản lý backup chung cho nhiều dịch vụ (lịch, thời gian giữ, chép sang region hoặc account khác), và **export to S3**, xuất dữ liệu ở một thời điểm ra S3 để phân tích bằng Athena. Export cần bật PITR, không tốn RCU và không ảnh hưởng hiệu năng của bảng.

#### 6. DAX: cache đặt trước DynamoDB

##### 6.1. DAX là gì

DynamoDB trả GetItem trong vài mili giây. Với phần lớn API, như vậy là đủ. DAX dành cho trường hợp cần nhanh hơn nữa, hoặc khi cùng một item bị đọc rất nhiều lần (hot key) và ta muốn giảm số lần đọc trả tiền.

DAX là một cluster các node cache chạy **trong VPC** của bạn. App gọi DAX bằng client DAX, với **cùng API** như DynamoDB (GetItem, Query, PutItem...), nên đổi từ DynamoDB sang DAX chủ yếu là đổi chỗ tạo client. DAX có hai cache:

- **Item cache**: lưu kết quả GetItem và BatchGetItem theo khoá.
- **Query cache**: lưu kết quả Query và Scan theo đúng tham số của câu lệnh.

Cả hai có TTL mặc định 5 phút. Khi app ghi qua DAX, DAX ghi xuống DynamoDB trước rồi cập nhật item cache (write-through). Query cache thì **không** được cập nhật hay xoá khi item thay đổi; nó chỉ hết hạn theo TTL.

So với ElastiCache ở Bài 31:

| | DAX | ElastiCache (Valkey/Redis) |
|---|---|---|
| Dùng với | Chỉ DynamoDB | Mọi nguồn dữ liệu |
| Code | Đổi client, giữ nguyên lệnh | Tự viết logic cache-aside: đọc cache, miss thì đọc DB, ghi lại cache |
| Ghi | Write-through tự động qua item cache | App tự xoá hoặc cập nhật key |
| Strongly consistent read | Không cache, chuyển thẳng xuống DynamoDB | Tuỳ app |
| Kiểu dữ liệu khác (sorted set, counter, pub/sub) | Không | Có |

Một cluster DAX có một node **primary** và các node **read replica**. Primary nhận lần ghi và cập nhật cache, rồi chép sang các replica. Form tạo cluster trên console ghi rõ: cluster cần high availability nên có ít nhất ba node. Lab dùng một node cho rẻ.

##### 6.2. Form tạo cluster trên console

Trên console, vào **DynamoDB > DAX > Clusters > Create cluster**. Bước đầu tiên chọn cỡ node và số node. Sau khi chọn **t-type family**, form chỉ còn bốn cỡ node, và số node mặc định là 3:

![Form tạo cluster DAX: chọn t-type family, bốn cỡ node, số node mặc định 3](/assets/images/post_256/console-04-dax-nodes.jpg)

Các bước sau hỏi mạng, bảo mật và tham số. Tôi không bấm tạo trên console mà làm bằng Terraform ở mục 6.3; bảng dưới đây ghi lại các tham số chính:

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| Node type | Cỡ máy của mỗi node, quyết định RAM cho cache | `dax.t3.small` (2 GiB) | Dữ liệu cần cache lớn hoặc tải đều cao: họ `r` (bộ nhớ cố định, không phụ thuộc CPU credit) |
| Number of nodes | Một primary và các read replica | 1 | Production: ít nhất 3 node. Thêm node khi đọc nhiều |
| Subnet group | Các subnet DAX được đặt node | Ba subnet private của `todo-vpc` | Hiếm khi đổi |
| Security group | Ai được nối vào DAX | `todo-dax-sg`, chỉ nhận port 9111 từ SG của máy app | Thêm nguồn khi có dịch vụ khác cần đọc |
| IAM role | Quyền DAX dùng để đọc ghi bảng thay cho app | `todo-dax-role`, chỉ trên bảng `todos` | Thêm bảng khi DAX phục vụ nhiều bảng |
| Encryption in transit | Mã hoá giữa app và DAX (TLS) | Bật, endpoint `daxs://` port 9111 | Luôn bật |
| Encryption at rest | Mã hoá dữ liệu trên node | Bật | Luôn bật |
| Parameter group | Cấu hình cluster, chủ yếu là TTL của hai cache | `default.dax1.0` (5 phút) | Dữ liệu ít đổi: TTL dài hơn; cần mới hơn: TTL ngắn hơn |

##### 6.3. Stack infra/dax

DAX có vòng đời riêng (tạo khi cần, xoá khi xong), nên tôi đặt nó trong stack mới `infra/dax`. Stack đọc VPC, subnet private, SG của máy app và bảng `todos` bằng data source, rồi tạo role, subnet group, security group và cluster:

```hcl
# Bài 33: DAX, cache trong bộ nhớ đặt trước bảng todos.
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

data "aws_dynamodb_table" "todos" {
  name = "todos"
}

# ---------- Quyền của DAX: DAX đọc ghi DynamoDB thay cho app ----------
data "aws_iam_policy_document" "dax_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["dax.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "dax" {
  name               = "todo-dax-role"
  assume_role_policy = data.aws_iam_policy_document.dax_assume.json
}

data "aws_iam_policy_document" "dax_table" {
  statement {
    actions = ["dynamodb:GetItem", "dynamodb:BatchGetItem", "dynamodb:Query", "dynamodb:Scan",
               "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem",
               "dynamodb:BatchWriteItem", "dynamodb:ConditionCheckItem", "dynamodb:DescribeTable"]
    resources = [data.aws_dynamodb_table.todos.arn, "${data.aws_dynamodb_table.todos.arn}/index/*"]
  }
}

resource "aws_iam_role_policy" "dax_table" {
  name   = "todos-table"
  role   = aws_iam_role.dax.id
  policy = data.aws_iam_policy_document.dax_table.json
}

# ---------- Mạng: DAX nằm trong subnet private, chỉ máy app nối được ----------
resource "aws_dax_subnet_group" "todo" {
  name       = "todo-dax"
  subnet_ids = data.aws_subnets.private.ids
}

resource "aws_security_group" "dax" {
  name        = "todo-dax-sg"
  description = "DAX: port 9111 (TLS) from the app instances only"
  vpc_id      = data.aws_vpc.main.id
  tags        = { Name = "todo-dax-sg" }
}

resource "aws_vpc_security_group_ingress_rule" "dax_from_app" {
  security_group_id            = aws_security_group.dax.id
  referenced_security_group_id = data.aws_security_group.app.id
  ip_protocol                  = "tcp"
  from_port                    = 9111
  to_port                      = 9111
}

# ---------- Cluster ----------
resource "aws_dax_cluster" "todo" {
  cluster_name       = "todo-dax"
  node_type          = var.node_type
  replication_factor = var.nodes
  iam_role_arn       = aws_iam_role.dax.arn
  subnet_group_name  = aws_dax_subnet_group.todo.name
  security_group_ids = [aws_security_group.dax.id]

  cluster_endpoint_encryption_type = "TLS" # mã hoá giữa app và DAX
  server_side_encryption {
    enabled = true # mã hoá dữ liệu trên node
  }
}
```

`var.node_type` mặc định `dax.t3.small`, `var.nodes` mặc định 1. Quyền IAM ở đây có hai tầng, dễ nhầm. Role `todo-dax-role` là quyền của **DAX** khi nó đọc ghi bảng thay cho app; app không cần quyền `dynamodb:*` cho các request đi qua DAX. Quyền của **app** để gọi DAX là các action `dax:*`, thêm ở mục 6.4.

`terraform plan` báo 6 resource cần tạo. Apply mất hơn 7 phút, gần hết là thời gian tạo cluster:

```
aws_security_group.dax: Creation complete after 2s [id=sg-0db015ce02d066f06]
aws_dax_subnet_group.todo: Creation complete after 2s [id=todo-dax]
aws_iam_role.dax: Creation complete after 2s [id=todo-dax-role]
aws_vpc_security_group_ingress_rule.dax_from_app: Creation complete after 0s [id=sgr-00a4fb5b65cd37e5c]
aws_iam_role_policy.dax_table: Creation complete after 1s [id=todo-dax-role:todos-table]
aws_dax_cluster.todo: Creation complete after 7m15s [id=todo-dax]
Apply complete! Resources: 6 added, 0 changed, 0 destroyed.
```

Xem cluster và tham số mặc định:

```
$ aws dax describe-clusters --cluster-names todo-dax --query "Clusters[0].{Status:Status,Nodes:TotalNodes,Type:NodeType,Url:ClusterDiscoveryEndpoint.URL,Port:ClusterDiscoveryEndpoint.Port,Encryption:ClusterEndpointEncryptionType}"
{
    "Status": "available",
    "Nodes": 1,
    "Type": "dax.t3.small",
    "Url": "daxs://todo-dax.owccay.dax-clusters.ap-southeast-1.amazonaws.com",
    "Port": 9111,
    "Encryption": "TLS"
}

$ aws dax describe-parameters --parameter-group-name default.dax1.0 --query "Parameters[].[ParameterName,ParameterValue]" --output text
query-ttl-millis	300000
record-ttl-millis	300000
```

`Url` là endpoint app dùng để nối; `daxs://` nghĩa là có TLS. Hai tham số là TTL của query cache và item cache, đều 300.000 mili giây, tức 5 phút.

##### 6.4. Quyền gọi DAX cho app

Trong `infra/asg/iam.tf`, thêm một policy cho role của máy app, chỉ tạo khi biến `dax_cluster_arn` có giá trị:

```hcl
# Bài 33: quyền gọi DAX. DAX dùng action riêng (dax:...), cấp trên ARN của cluster;
# quyền dynamodb:... ở trên không có tác dụng với request gửi tới DAX.
data "aws_iam_policy_document" "dax" {
  count = var.dax_cluster_arn == "" ? 0 : 1
  statement {
    actions   = ["dax:GetItem", "dax:BatchGetItem", "dax:Query", "dax:PutItem", "dax:UpdateItem", "dax:DeleteItem"]
    resources = [var.dax_cluster_arn]
  }
}

resource "aws_iam_role_policy" "dax" {
  count  = var.dax_cluster_arn == "" ? 0 : 1
  name   = "todo-dax"
  role   = aws_iam_role.app.id
  policy = data.aws_iam_policy_document.dax[0].json
}
```

Biến khai báo trong `variables.tf` với mặc định `""`, và đặt giá trị trong `terraform.tfvars` bằng output của stack `infra/dax`:

```hcl
dax_cluster_arn = "arn:aws:dax:ap-southeast-1:111122223333:cache/todo-dax"
```

Plan chỉ có `aws_iam_role_policy.dax[0] will be created`, `Plan: 1 to add, 0 to change, 0 to destroy`: máy app không bị thay.

##### 6.5. Cài client DAX lên máy app

Python dùng gói `amazon-dax-client`. Máy app nằm trong subnet private, không có NAT, nên không `pip install` trực tiếp được. Tôi tải gói và hai thư viện nó cần (`antlr4-python3-runtime`, `six`) trên laptop, gói thành một file nén 228 KB, rồi chép lên máy app qua EC2 Instance Connect Endpoint (EICE, đã dùng ở Bài 28; tôi tạo lại endpoint này bằng CLI cho bài này). Trong dự án thật, bạn đưa gói vào image hoặc vào bước build, giống mọi thư viện khác.

Trên máy app, tạo client DAX gần giống tạo client DynamoDB của boto3:

```python
from amazondax import AmazonDaxClient

dax = AmazonDaxClient(endpoint_url="daxs://todo-dax.owccay.dax-clusters.ap-southeast-1.amazonaws.com",
                      region_name="ap-southeast-1")
dax.get_item(TableName="todos", Key={"owner": {"S": "u07"}, "todo_id": {"S": "1797007000000-000000"}})
```

##### 6.6. Đo độ trễ

Script dưới đây chạy trên máy app, gửi cùng một lệnh 200 lần tới DynamoDB và tới DAX, rồi in lần đầu, trung vị và p90 (90% lần nhanh hơn mức này):

```python
"""Chạy trên máy app: so sánh độ trễ của cùng một lệnh gửi tới DynamoDB và tới DAX.
Dùng: PYTHONPATH=~/daxlib python3 dax-bench.py daxs://<cluster endpoint>"""
import sys
import time

import boto3
from amazondax import AmazonDaxClient

REGION = "ap-southeast-1"
ddb = boto3.client("dynamodb", region_name=REGION)
dax = AmazonDaxClient(endpoint_url=sys.argv[1], region_name=REGION)
KEY = {"owner": {"S": "u07"}, "todo_id": {"S": "1797007000000-000000"}}
Q = dict(TableName="todos", KeyConditionExpression="#o = :o",
         ExpressionAttributeNames={"#o": "owner"}, ExpressionAttributeValues={":o": {"S": "u07"}})


def bench(name, fn, n=200):
    t = []
    for _ in range(n):
        s = time.perf_counter()
        fn()
        t.append((time.perf_counter() - s) * 1000)
    first = t[0]
    t.sort()
    print(f"{name:34} lần đầu {first:6.1f} ms, trung vị {t[n // 2]:5.2f} ms, p90 {t[int(n * .9)]:5.2f} ms")


bench("DynamoDB GetItem", lambda: ddb.get_item(TableName="todos", Key=KEY))
bench("DAX GetItem", lambda: dax.get_item(TableName="todos", Key=KEY))
bench("DynamoDB Query u07 (100 item)", lambda: ddb.query(**Q))
bench("DAX Query u07 (100 item)", lambda: dax.query(**Q))
Q5 = dict(Q, Limit=5)
bench("DynamoDB Query u07, Limit 5", lambda: ddb.query(**Q5))
bench("DAX Query u07, Limit 5", lambda: dax.query(**Q5))
bench("DAX GetItem, ConsistentRead", lambda: dax.get_item(TableName="todos", Key=KEY, ConsistentRead=True), 50)
```

```
DynamoDB GetItem                   lần đầu   31.4 ms, trung vị  3.07 ms, p90  3.51 ms
DAX GetItem                        lần đầu   22.7 ms, trung vị  1.27 ms, p90  1.42 ms
DynamoDB Query u07 (100 item)      lần đầu   10.1 ms, trung vị  7.52 ms, p90  7.90 ms
DAX Query u07 (100 item)           lần đầu   12.1 ms, trung vị  7.25 ms, p90  8.09 ms
DynamoDB Query u07, Limit 5        lần đầu    4.8 ms, trung vị  3.81 ms, p90  4.12 ms
DAX Query u07, Limit 5             lần đầu   41.0 ms, trung vị  2.27 ms, p90  2.58 ms
DAX GetItem, ConsistentRead        lần đầu    7.5 ms, trung vị  4.56 ms, p90  7.11 ms
```

Đọc kết quả theo từng dòng:

- **GetItem**: DAX trung vị 1,27 ms, DynamoDB 3,07 ms. Lần đầu của mỗi bên chậm vì phải mở kết nối TLS; lần đầu qua DAX còn là cache miss (DAX phải đọc DynamoDB).
- **Query 100 item**: hai bên gần bằng nhau (7,25 và 7,52 ms). Lý do không nằm ở mạng. Tôi chạy profiler trên 50 lần Query: thời gian chờ socket chỉ khoảng 2,4 ms mỗi lần, phần còn lại là CPU của máy app (`t4g.micro`) để giải mã 100 item trong Python. Khi phần lớn thời gian là xử lý ở client, cache nhanh hơn ở phía server không giúp được nhiều.
- **Query 5 item**: khi kết quả nhỏ, DAX lại nhanh hơn rõ (2,27 so với 3,81 ms). Lần đầu 41 ms là query cache miss.
- **ConsistentRead**: DAX không phục vụ strongly consistent read từ cache mà chuyển thẳng xuống DynamoDB, nên còn chậm hơn gọi DynamoDB trực tiếp (4,56 so với 3,07 ms) vì thêm một chặng.

Kết luận cho todo API: chênh lệch vài mili giây không đáng 0,061 USD mỗi giờ (khoảng 45 USD mỗi tháng cho một node, chưa kể cần ba node cho production). DAX đáng tiền khi đọc rất nhiều lần cùng một item, cần độ trễ dưới mili giây, hoặc muốn giảm số RCU phải trả cho các item bị đọc liên tục.

##### 6.7. Lúc nào DAX trả dữ liệu cũ

Cache nào cũng có lúc trả dữ liệu cũ; điều quan trọng là biết khi nào. Script dưới đây thử ba tình huống trên todo đầu tiên của `u08`:

```python
"""Chạy trên máy app: khi nào DAX trả dữ liệu cũ.
Dùng: PYTHONPATH=~/daxlib python3 dax-stale.py daxs://<cluster endpoint>"""
import sys
import time

import boto3
from amazondax import AmazonDaxClient

REGION = "ap-southeast-1"
ddb = boto3.client("dynamodb", region_name=REGION)
dax = AmazonDaxClient(endpoint_url=sys.argv[1], region_name=REGION)
KEY = {"owner": {"S": "u08"}, "todo_id": {"S": "1797008000000-000000"}}


def title(client):
    return client.get_item(TableName="todos", Key=KEY)["Item"]["title"]["S"]


def set_title(client, text):
    client.update_item(TableName="todos", Key=KEY, UpdateExpression="SET title = :t",
                       ExpressionAttributeValues={":t": {"S": text}})


def count_u08(client):
    return client.query(TableName="todos", KeyConditionExpression="#o = :o", Select="COUNT",
                        ExpressionAttributeNames={"#o": "owner"},
                        ExpressionAttributeValues={":o": {"S": "u08"}})["Count"]


print("1. Đọc qua DAX (đưa item vào item cache):", title(dax))
set_title(ddb, "Sửa thẳng trên DynamoDB")
print("2. Sửa thẳng trên DynamoDB, bỏ qua DAX.")
print("   Đọc qua DAX:     ", title(dax))
print("   Đọc từ DynamoDB: ", title(ddb))
set_title(dax, "Sửa qua DAX")
print("3. Sửa qua DAX (write-through). Đọc qua DAX:", title(dax))
print("4. Query cache: số todo của u08 qua DAX:", count_u08(dax))
dax.put_item(TableName="todos", Item={"owner": {"S": "u08"}, "todo_id": {"S": f"{int(time.time() * 1000):013d}-dax"},
                                       "title": {"S": "Thêm qua DAX"}})
print("   Thêm một todo cho u08 qua DAX.")
print("   Query qua DAX:     ", count_u08(dax))
print("   Query từ DynamoDB: ", count_u08(ddb))
```

```
1. Đọc qua DAX (đưa item vào item cache): Việc số 0 của u08
2. Sửa thẳng trên DynamoDB, bỏ qua DAX.
   Đọc qua DAX:      Việc số 0 của u08
   Đọc từ DynamoDB:  Sửa thẳng trên DynamoDB
3. Sửa qua DAX (write-through). Đọc qua DAX: Sửa qua DAX
4. Query cache: số todo của u08 qua DAX: 100
   Thêm một todo cho u08 qua DAX.
   Query qua DAX:      100
   Query từ DynamoDB:  101
```

- **Bước 2**: một chương trình khác sửa thẳng trên DynamoDB. DAX không biết, vẫn trả title cũ cho tới khi item hết TTL trong item cache. Nếu có job, Lambda hay người dùng console sửa bảng trực tiếp, app đọc qua DAX sẽ thấy dữ liệu cũ tối đa 5 phút.
- **Bước 3**: ghi qua DAX thì item cache được cập nhật ngay.
- **Bước 4**: kể cả khi ghi qua DAX, query cache vẫn trả 100 trong khi bảng đã có 101 todo. DAX không xoá kết quả Query đã cache khi một item thay đổi.

Hơn 5 phút sau, query cache hết hạn:

```
# 23:31:10
Hơn 5 phút sau: Query qua DAX = 101 | từ DynamoDB = 101
```

Với todo API, query cache nghĩa là danh sách todo có thể thiếu todo vừa tạo tới 5 phút: không chấp nhận được cho người vừa bấm "Thêm". Nếu dùng DAX cho API kiểu này, nên đặt `query-ttl-millis` ngắn, hoặc chỉ đọc danh sách qua DynamoDB và dùng DAX cho GetItem.

#### 7. Global Tables: bảng ở nhiều region

##### 7.1. Global Tables hoạt động thế nào

Mọi thứ đến giờ đều ở Singapore. Nếu app có người dùng ở Nhật, mỗi request đọc ghi phải đi từ Tokyo sang Singapore và quay lại. Và nếu cả region Singapore gặp sự cố, app ngừng hoạt động. **Global Tables** giải quyết cả hai: bảng có một **replica** đầy đủ ở mỗi region bạn chọn, app ở region nào đọc ghi replica ở region đó, và DynamoDB tự chép thay đổi sang các replica còn lại.

Một số điểm cần nắm:

- Phiên bản hiện tại là **2019.11.21**. Phiên bản cũ 2017.11.29 (legacy) có cách tạo khác; đề thi và tài liệu mới đều nói về bản hiện tại. Với bản hiện tại, bạn không tạo bảng riêng ở từng region mà thêm replica vào bảng đang có.
- Global Tables dựa trên Streams: với MREC (chế độ mặc định, xem dưới), mọi replica đều có stream bật sẵn.
- Mặc định là **multi-Region eventual consistency (MREC)**: ghi ở một region trả về ngay, rồi được chép sang region khác, theo tài liệu AWS thường trong vòng một giây. Mọi replica đều ghi được (multi-active). Khi hai region cùng sửa một item, DynamoDB giữ lần ghi có mốc thời gian muộn hơn: **last writer wins**.
- Ngoài ra còn có **multi-Region strong consistency (MRSC)**: lần ghi chỉ trả về sau khi đã chép sang ít nhất một region khác, nên đọc strongly consistent ở region nào cũng thấy dữ liệu mới nhất. MRSC cần đúng ba region (ba replica, hoặc hai replica và một witness), và có nhiều giới hạn: không TTL, không LSI, không transaction, không thêm replica sau khi tạo.
- Tiền: mỗi replica tính tiền lưu trữ ở region của nó, và mỗi lần ghi tính thêm một **replicated write** ở mỗi region nhận bản chép (giá như một lần ghi thường của region đó, ở Tokyo 0,715 USD mỗi triệu). Không có phí chuyển dữ liệu riêng cho việc chép giữa các region.

##### 7.2. Thêm replica ở Tokyo bằng Terraform

Trong `infra/dynamodb`, thêm biến danh sách region và một block `dynamic "replica"` sinh một replica cho mỗi region:

```hcl
variable "replica_regions" {
  description = "Bài 33: các region nhận bản sao (Global Tables); rỗng là bảng thường"
  type        = list(string)
  default     = []
}
```

```hcl
  # Bài 33: Global Tables. Mỗi region trong danh sách có một bản sao đầy đủ của bảng,
  # đọc và ghi được ở mọi region. Cần Streams với NEW_AND_OLD_IMAGES (đã bật ở trên).
  dynamic "replica" {
    for_each = var.replica_regions
    content {
      region_name            = replica.value
      point_in_time_recovery = true
    }
  }
```

`terraform.tfvars` của stack đặt `replica_regions = ["ap-northeast-1"]`. Plan là một thay đổi tại chỗ, thêm một block `replica`:

```
      + replica {
          + arn                         = (known after apply)
          + consistency_mode            = "EVENTUAL"
          + deletion_protection_enabled = (known after apply)
          + kms_key_arn                 = (known after apply)
          + point_in_time_recovery      = true
          + propagate_tags              = false
          + region_name                 = "ap-northeast-1"
          + stream_arn                  = (known after apply)
          + stream_label                = (known after apply)
        }

        # (7 unchanged blocks hidden)
    }

Plan: 0 to add, 1 to change, 0 to destroy.
```

`consistency_mode = "EVENTUAL"` là MREC. Lần apply đầu của tôi bị lỗi sau 13 giây:

```
Error: updating AWS DynamoDB Table (todos): updating replicas, while creating: creating replica (ap-northeast-1): operation error DynamoDB: UpdateTable, https response error StatusCode: 400, RequestID: ..., api error AccessDeniedException: 'UnrecognizedClientException':'The security token included in the request is invalid. ...'
```

Lần đầu một account dùng Global Tables, DynamoDB tạo service-linked role `AWSServiceRoleForDynamoDBReplication`. Role này có thời điểm tạo là 23:16:42, ngay trong lúc apply (23:16:39 tới 23:16:52), nên nhiều khả năng lỗi đến từ việc role vừa tạo chưa kịp có hiệu lực. Tôi gửi lại yêu cầu tạo replica bằng CLI lúc 23:17:23 và lần này được nhận:

```bash
aws dynamodb update-table --table-name todos --replica-updates '[{"Create":{"RegionName":"ap-northeast-1"}}]'
```

Vì replica được tạo ngoài Terraform, tôi đồng bộ lại state bằng `terraform plan -refresh-only` rồi apply plan đó (chỉ ghi vào state, không đổi gì trên AWS). Plan thường sau đó còn một khác biệt: replica tạo bằng CLI chưa bật PITR, trong khi code có `point_in_time_recovery = true`. Tôi bật PITR cho replica bằng `aws dynamodb update-continuous-backups --region ap-northeast-1 ...`, refresh thêm lần nữa, và `terraform plan` báo `No changes`. Nếu bạn gặp lỗi tương tự, có thể thử chạy lại `terraform apply` sau một hai phút thay vì dùng CLI; tôi chưa thử cách này.

Replica chuyển sang `ACTIVE` lúc 23:28:43, khoảng 11 phút sau lệnh tạo. Thời gian này phụ thuộc lượng dữ liệu cần chép ban đầu; bảng lab chỉ khoảng 2.100 item. Tab **Global tables** của bảng:

![Global tables: version 2019.11.21, Eventual, replica Tokyo và Singapore đều Active](/assets/images/post_256/console-05-global-tables.jpg)

Dữ liệu ghi trước khi có replica cũng được chép sang:

```
$ aws dynamodb query --region ap-southeast-1 --table-name todos --key-condition-expression "#o = :o" --expression-attribute-names '{"#o":"owner"}' --expression-attribute-values '{":o":{"S":"u07"}}' --select COUNT --query Count
100
$ aws dynamodb query --region ap-northeast-1 --table-name todos --key-condition-expression "#o = :o" --expression-attribute-names '{"#o":"owner"}' --expression-attribute-values '{":o":{"S":"u07"}}' --select COUNT --query Count
100
```

##### 7.3. Đo độ trễ chép và thử ghi đè cùng lúc

Script dưới đây chạy từ laptop. Phần đầu ghi một item ở Singapore, rồi liên tục GetItem ở Tokyo cho tới khi thấy item, lặp 10 lần. Phần sau ghi cùng một item ở cả hai region gần như cùng lúc (hai thread), rồi đọc lại ở cả hai nơi.

```python
"""Global Tables: đo độ trễ chép từ Singapore sang Tokyo, rồi thử ghi đè cùng lúc ở hai region.
Dùng: python gt-lag.py   (chạy từ laptop; cần quyền DynamoDB ở cả hai region)"""
import threading
import time

import boto3

sg = boto3.client("dynamodb", region_name="ap-southeast-1")
tk = boto3.client("dynamodb", region_name="ap-northeast-1")

lags = []
for i in range(10):
    key = {"owner": {"S": "gt"}, "todo_id": {"S": f"lag-{int(time.time() * 1000)}-{i}"}}
    sg.put_item(TableName="todos", Item={**key, "title": {"S": f"ghi ở Singapore lần {i}"}})
    t0 = time.perf_counter()
    while "Item" not in tk.get_item(TableName="todos", Key=key):
        time.sleep(0.05)
    lags.append(time.perf_counter() - t0)
lags.sort()
print("Chép Singapore -> Tokyo, 10 lần: " + ", ".join(f"{x:.2f}" for x in lags) + " giây")
print(f"trung vị {lags[5]:.2f} giây (đã gồm thời gian một lần gọi GetItem sang Tokyo)")

# Ghi đè cùng một item ở hai region gần như cùng lúc.
key = {"owner": {"S": "gt"}, "todo_id": {"S": "conflict"}}
sg.put_item(TableName="todos", Item={**key, "title": {"S": "bản đầu"}})
time.sleep(3)


def write(client, text):
    client.put_item(TableName="todos", Item={**key, "title": {"S": text}})


a = threading.Thread(target=write, args=(sg, "ghi ở Singapore"))
b = threading.Thread(target=write, args=(tk, "ghi ở Tokyo"))
a.start(); b.start(); a.join(); b.join()
print("Ngay sau khi ghi:  Singapore =", sg.get_item(TableName="todos", Key=key, ConsistentRead=True)["Item"]["title"]["S"],
      "| Tokyo =", tk.get_item(TableName="todos", Key=key, ConsistentRead=True)["Item"]["title"]["S"])
time.sleep(5)
print("Sau 5 giây:        Singapore =", sg.get_item(TableName="todos", Key=key, ConsistentRead=True)["Item"]["title"]["S"],
      "| Tokyo =", tk.get_item(TableName="todos", Key=key, ConsistentRead=True)["Item"]["title"]["S"])
```

```
$ python gt-lag.py
Chép Singapore -> Tokyo, 10 lần: 0.74, 0.91, 0.93, 0.94, 1.08, 1.09, 1.09, 1.10, 1.10, 1.11 giây
trung vị 1.09 giây (đã gồm thời gian một lần gọi GetItem sang Tokyo)
Ngay sau khi ghi:  Singapore = ghi ở Singapore | Tokyo = ghi ở Tokyo
Sau 5 giây:        Singapore = ghi ở Tokyo | Tokyo = ghi ở Tokyo
```

Hai kết quả:

- **Độ trễ chép**: từ 0,74 tới 1,11 giây. Con số này gồm cả thời gian laptop gọi GetItem sang Tokyo, nên độ trễ thật nhỏ hơn một chút. CloudWatch có metric `ReplicationLatency` do chính DynamoDB đo; trong phút chạy script, nó ghi nhận 11 lần chép, trung bình 885 ms, lớn nhất 972 ms:

```
$ aws cloudwatch get-metric-statistics --namespace AWS/DynamoDB --metric-name ReplicationLatency --dimensions Name=TableName,Value=todos Name=ReceivingRegion,Value=ap-northeast-1 --start-time 2026-12-13T16:25:00Z --end-time 2026-12-13T16:45:00Z --period 60 --statistics Average Maximum SampleCount --query "sort_by(Datapoints,&Timestamp)[].[Timestamp,SampleCount,Average,Maximum]" --output text
2026-12-13T23:25:00+07:00	1.0	594.0	594.0
2026-12-13T23:26:00+07:00	1.0	293.0	293.0
2026-12-13T23:28:00+07:00	11.0	885.1818181818181	972.0
```

  Hai dòng đầu là những lần ghi trong lúc replica đang được tạo (đơn vị là mili giây).

- **Ghi đè cùng lúc**: ngay sau khi ghi, mỗi region thấy lần ghi của chính nó, dù đọc strongly consistent. Strongly consistent chỉ có nghĩa trong một region. Vài giây sau, khi bản chép tới nơi, cả hai cùng hội tụ về "ghi ở Tokyo", lần ghi có mốc thời gian muộn hơn. Lần ghi ở Singapore mất mà không có lỗi nào báo cho app.

Vì vậy, với MREC, nên thiết kế sao cho mỗi item chỉ được ghi ở một region tại một thời điểm, ví dụ người dùng ở Nhật luôn ghi vào Tokyo. Với dữ liệu không chấp nhận mất lần ghi (số dư, tồn kho), cân nhắc MRSC hoặc giữ một region ghi duy nhất.

#### 8. Kiểm tra

##### 8.1. Đọc lại cấu hình

| Thành phần | Cấu hình | Vì sao |
|---|---|---|
| Streams | `NEW_AND_OLD_IMAGES` | Chương trình đọc stream thấy cả trước và sau khi đổi; Global Tables cần loại này |
| TTL | Attribute `expires_at`, Number, Unix time theo giây | Tự xoá item hết hạn, không tốn WCU |
| PITR | Bật, giữ 35 ngày | Khôi phục khi app xoá nhầm |
| Transaction | Put todo + Update `#stats` trong một `TransactWriteItems` | Số đếm luôn khớp với số todo |
| DAX | 1 node `dax.t3.small`, TLS, trong subnet private, chỉ nhận từ SG của máy app | Lab; production nên có ít nhất 3 node |
| Quyền | DAX có role riêng để đọc ghi bảng; app có `dax:*` trên cluster | Hai tầng quyền tách biệt |
| Global Tables | Replica ở `ap-northeast-1`, MREC, PITR bật | Đọc ghi gần người dùng ở Nhật, chịu được sự cố một region |

##### 8.2. Chạy script kiểm tra

Script chạy trước khi xoá DAX và replica:

```bash
#!/bin/bash
# Kiểm tra lab Bài 33. Dùng: bash check-33.sh   (region chính ap-southeast-1, replica ap-northeast-1)
P=0; F=0
ok(){ echo "PASS  $1"; P=$((P+1)); }; no(){ echo "FAIL  $1"; F=$((F+1)); }
T="--table-name todos"

s=$(aws dynamodb describe-table $T --query "Table.StreamSpecification.[StreamEnabled,StreamViewType]" --output text)
[ "$s" = "True	NEW_AND_OLD_IMAGES" ] && ok "1. Streams bật, NEW_AND_OLD_IMAGES" || no "1. stream: $s"

t=$(aws dynamodb describe-time-to-live $T --query "TimeToLiveDescription.[TimeToLiveStatus,AttributeName]" --output text)
[ "$t" = "ENABLED	expires_at" ] && ok "2. TTL bật trên expires_at" || no "2. ttl: $t"

p=$(aws dynamodb describe-continuous-backups $T --query "ContinuousBackupsDescription.PointInTimeRecoveryDescription.PointInTimeRecoveryStatus" --output text)
[ "$p" = ENABLED ] && ok "3. PITR bật" || no "3. pitr: $p"

c=$(aws dynamodb query $T --key-condition-expression "#o = :o" --expression-attribute-names '{"#o":"owner"}' --expression-attribute-values '{":o":{"S":"u05"}}' --select COUNT --query Count)
[ "$c" = 100 ] && ok "4. u05 có lại 100 todo sau khi khôi phục" || no "4. u05: $c"

n=$(aws dynamodb transact-get-items --transact-items '[{"Get":{"TableName":"todos","Key":{"owner":{"S":"an"},"todo_id":{"S":"tx33-1"}}}},{"Get":{"TableName":"todos","Key":{"owner":{"S":"an"},"todo_id":{"S":"#stats"}}}}]' --query "Responses[].Item.[todo_id.S,open_count.N]" --output text | tr '\n\t' '  ')
case "$n" in *tx33-1*"#stats 1"*) ok "5. transaction: tx33-1 có, open_count = 1";; *) no "5. transaction: $n";; esac

d=$(aws dax describe-clusters --cluster-names todo-dax --query "Clusters[0].[Status,ClusterEndpointEncryptionType]" --output text 2>&1)
a=$(aws iam get-role-policy --role-name todo-asg-app-role --policy-name todo-dax --query "PolicyDocument.Statement[0].Action" --output text 2>&1)
[ "$d" = "available	TLS" ] && case "$a" in *dax:GetItem*) true;; *) false;; esac && ok "6. DAX available (TLS), app có quyền dax:*" || no "6. dax: $d / $a"

r=$(aws dynamodb describe-table $T --query "Table.Replicas[?RegionName=='ap-northeast-1'].ReplicaStatus" --output text)
[ "$r" = ACTIVE ] && ok "7. replica ap-northeast-1 ACTIVE" || no "7. replica: $r"

id="check33-$(date +%s)"
aws dynamodb put-item $T --item "{\"owner\":{\"S\":\"gt\"},\"todo_id\":{\"S\":\"$id\"},\"title\":{\"S\":\"check-33\"}}"
got=None; for i in $(seq 1 10); do
  got=$(aws dynamodb get-item --region ap-northeast-1 $T --key "{\"owner\":{\"S\":\"gt\"},\"todo_id\":{\"S\":\"$id\"}}" --query Item.title.S --output text)
  [ "$got" = check-33 ] && break; sleep 1
done
[ "$got" = check-33 ] && ok "8. ghi ở Singapore, đọc được ở Tokyo ($id)" || no "8. Tokyo: $got"

echo "Kết quả: $P PASS, $F FAIL"
```

```
PASS  1. Streams bật, NEW_AND_OLD_IMAGES
PASS  2. TTL bật trên expires_at
PASS  3. PITR bật
PASS  4. u05 có lại 100 todo sau khi khôi phục
PASS  5. transaction: tx33-1 có, open_count = 1
PASS  6. DAX available (TLS), app có quyền dax:*
PASS  7. replica ap-northeast-1 ACTIVE
PASS  8. ghi ở Singapore, đọc được ở Tokyo (check33-1797179576)
Kết quả: 8 PASS, 0 FAIL
```

#### Dọn tài nguyên

DAX tính tiền theo giờ dù không ai dùng, và replica Tokyo tính tiền lưu trữ và mỗi lần ghi; cả hai không cần cho các bài sau. Xoá theo thứ tự: bỏ quyền `dax:*` của app trước, rồi xoá cluster, rồi bỏ replica:

```bash
# 1. Bỏ dòng dax_cluster_arn trong infra/asg/terraform.tfvars, rồi:
terraform -chdir=infra/asg plan -out tfplan      # 1 to destroy: aws_iam_role_policy.dax[0]
terraform -chdir=infra/asg apply tfplan

# 2. Xoá DAX
terraform -chdir=infra/dax plan -destroy -out tfplan   # 6 to destroy
terraform -chdir=infra/dax apply tfplan

# 3. Đặt replica_regions = [] trong infra/dynamodb/terraform.tfvars, rồi:
terraform -chdir=infra/dynamodb plan -out tfplan      # 1 to change: bỏ block replica
terraform -chdir=infra/dynamodb apply tfplan

# 4. Backup on-demand và bảng khôi phục
aws dynamodb delete-backup --backup-arn <ARN của todos-bai33>
aws dynamodb delete-table --table-name todos-restored   # đã xoá ở mục 5.2
```

Trong lab, xoá policy mất vài giây, xoá cluster DAX mất khoảng 5 phút rưỡi (cả stack 331 giây), bỏ replica mất 1 phút 48 giây (`Modifications complete after 1m48s`). Sau đó bảng trong Tokyo không còn (`aws dynamodb list-tables --region ap-northeast-1` trả danh sách rỗng), `describe-table` trên bảng gốc không còn `Replicas`, và backup `todos-bai33` ở trạng thái `DELETED`.

Bảng `todos` (với Streams, TTL, PITR), ALB, máy app và CloudFront giữ lại cho Bài 34. PITR tính tiền theo dung lượng bảng; với vài trăm KB thì không đáng kể. Nếu bạn dừng ở đây, xoá thêm `infra/web`, `infra/asg`, `infra/dynamodb` như ở cuối Bài 32.

#### Tóm tắt

- **Streams** ghi mọi thay đổi của item, giữ 24 giờ, theo thứ tự trong từng item. `NEW_AND_OLD_IMAGES` cho thấy cả trước và sau. Dùng để kích hoạt xử lý sau khi ghi (thường bằng Lambda), đồng bộ sang hệ thống khác, và là nền của Global Tables.
- **TTL** tự xoá item có attribute hết hạn (Number, Unix time theo giây), không tốn WCU, nhưng không đúng giờ (lab: khoảng 12 phút; tài liệu: có thể vài ngày). Item hết hạn vẫn đọc được cho tới khi bị xoá, nên phải lọc khi đọc. Lần xoá do TTL hiện trong stream với `userIdentity` là `dynamodb.amazonaws.com`.
- **Transaction** gom tối đa 100 item (4 MB), có thể nhiều bảng trong cùng account và region, tất cả hoặc không gì cả, tốn gấp đôi capacity. Khi bị huỷ, `CancellationReasons` cho biết thao tác nào gây lỗi.
- **Backup on-demand** giữ tới khi xoá; **PITR** khôi phục về bất kỳ giây nào trong tối đa 35 ngày. Khôi phục luôn ra bảng mới, không mang theo stream, TTL, auto scaling, IAM policy, alarm, tag. Cách thường dùng: chép phần dữ liệu bị mất về bảng gốc.
- **DAX** là cache trong VPC, cùng API với DynamoDB, có item cache và query cache (mặc định 5 phút). Write-through cập nhật item cache; query cache chỉ hết hạn theo TTL; ghi thẳng vào DynamoDB làm DAX trả dữ liệu cũ; strongly consistent read không được cache. Lab: GetItem 1,27 ms qua DAX so với 3,07 ms trực tiếp.
- **Global Tables** (2019.11.21) có replica đọc ghi được ở nhiều region. MREC chép trong khoảng một giây (lab: dưới 1 giây theo CloudWatch), xung đột giải quyết bằng last writer wins; MRSC cho strongly consistent giữa ba region nhưng có nhiều giới hạn.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Mỗi khi item trong DynamoDB thay đổi, gọi một hàm xử lý" | **DynamoDB Streams** + **Lambda** |
| "Xoá dữ liệu cũ (session, log) mà không tốn capacity, không viết job" | **TTL** |
| "Ghi nhiều item, tất cả thành công hoặc không cái nào" | **TransactWriteItems** |
| "Khôi phục bảng về trạng thái vài giờ trước, khi app xoá nhầm" | **PITR** (restore ra bảng mới) |
| "Giữ backup nhiều năm, quản lý tập trung, chép sang region khác" | **AWS Backup** |
| "Phân tích dữ liệu DynamoDB bằng Athena, không ảnh hưởng bảng" | **Export to S3** (cần PITR) |
| "Độ trễ đọc dưới mili giây, ít sửa code, chỉ DynamoDB" | **DAX** |
| "Cache cho nhiều nguồn dữ liệu, cần sorted set, pub/sub" | **ElastiCache**, không phải DAX |
| "Hot key bị đọc liên tục, muốn giảm RCU" | **DAX** |
| "Người dùng ở nhiều châu lục, đọc ghi độ trễ thấp ở mỗi nơi, multi-active" | **Global Tables** |
| "DR cho DynamoDB với RPO khoảng một giây" | **Global Tables** |
| "Hai region cùng ghi một item" | **Last writer wins** (MREC) |

#### Câu hỏi ôn tập

**Câu 1.** Một app lưu session đăng nhập trong DynamoDB, mỗi session hết hạn sau 30 phút. Đội vận hành muốn dữ liệu cũ tự biến mất mà không tốn capacity ghi và không phải viết job. Đồng thời API không được chấp nhận session đã hết hạn. Cách nào đúng?

- A. Bật TTL trên attribute hết hạn, và API kiểm tra thời điểm hết hạn khi đọc.
- B. Bật TTL; DynamoDB xoá đúng lúc hết hạn nên API không cần kiểm tra.
- C. Viết Lambda chạy mỗi phút, Scan và xoá session hết hạn.
- D. Dùng DAX với TTL 30 phút.

<details markdown="1">
<summary>Đáp án</summary>

**A.** TTL xoá item hết hạn không tốn WCU, nhưng không đúng giờ: trong lab là khoảng 12 phút, tài liệu AWS nói có thể vài ngày, và trong lúc đó item vẫn đọc được (mục 3). Vì vậy API phải tự kiểm tra. B sai vì TTL không xoá đúng giờ. C tốn RCU cho Scan và WCU cho việc xoá. D chỉ là cache, không xoá dữ liệu trong bảng.
</details>

**Câu 2.** Một kỹ sư lỡ chạy script xoá dữ liệu của nhiều khách hàng trong bảng DynamoDB lúc 10:05. Bảng đã bật PITR. Cách khôi phục nào đúng?

- A. Khôi phục bảng về 10:04, ghi đè lên bảng hiện tại.
- B. Khôi phục về 10:04 ra một bảng mới, rồi chép dữ liệu bị xoá về bảng gốc (hoặc chuyển app sang bảng mới sau khi cấu hình lại).
- C. Lấy dữ liệu từ DynamoDB Streams, vì stream giữ dữ liệu 35 ngày.
- D. Không làm được vì DynamoDB đã chép lần xoá sang ba AZ.

<details markdown="1">
<summary>Đáp án</summary>

**B.** PITR luôn khôi phục ra bảng mới, không ghi đè bảng đang có, và bảng mới không mang theo stream, TTL, auto scaling, IAM policy, alarm, tag (mục 5.2). A không làm được. C sai: stream chỉ giữ 24 giờ, và dù bản ghi `REMOVE` có `OldImage`, dựng lại từ stream phức tạp hơn nhiều. D sai vì PITR giữ lịch sử thay đổi.
</details>

**Câu 3.** Một app đọc DynamoDB qua DAX. Một Lambda khác cập nhật giá sản phẩm bằng cách ghi thẳng vào DynamoDB. Người dùng phàn nàn rằng giá mới đôi khi vài phút sau mới hiện. Nguyên nhân và cách sửa phù hợp?

- A. DynamoDB chép chậm giữa các AZ; bật strongly consistent read trong DAX.
- B. DAX vẫn giữ item cũ trong item cache cho tới khi hết TTL, vì lần ghi không đi qua DAX; cho Lambda ghi qua DAX, hoặc giảm TTL của item cache.
- C. Query cache của DAX bị lỗi; khởi động lại cluster.
- D. Global Tables gây chậm; bỏ replica.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Ghi thẳng vào DynamoDB thì DAX không biết, và tiếp tục trả item cũ cho tới khi item hết TTL (mặc định 5 phút) (mục 6.7). Ghi qua DAX thì item cache được cập nhật ngay (write-through). A sai: nguyên nhân không phải việc chép giữa các AZ; còn đọc strongly consistent qua DAX thì DAX chuyển thẳng xuống DynamoDB, tức là bỏ hẳn cache. C và D không liên quan.
</details>

**Câu 4.** Một công ty có người dùng ở Mỹ và châu Âu, cần đọc ghi với độ trễ thấp ở cả hai nơi, và app vẫn chạy được khi một region gặp sự cố. Dữ liệu ở DynamoDB. Giải pháp nào phù hợp nhất?

- A. Một bảng ở Mỹ, đặt DAX ở châu Âu.
- B. Global Tables với replica ở hai region; app ở mỗi region ghi vào replica gần nhất.
- C. Backup on-demand hằng giờ và khôi phục sang region kia khi có sự cố.
- D. Bảng ở Mỹ với một read replica ở châu Âu.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Global Tables cho mỗi region một replica đọc ghi được, chép giữa các region thường trong khoảng một giây (mục 7). A sai: DAX chạy trong VPC cùng region với bảng, và không giúp ghi. C cho RPO một giờ và RTO dài. D: DynamoDB không có khái niệm read replica kiểu RDS.
</details>

**Câu 5.** Khi thêm một todo, app phải ghi todo mới và tăng bộ đếm trong một item khác. Nếu todo đã tồn tại thì không được tăng bộ đếm. Cách nào đảm bảo điều này?

- A. Hai lệnh PutItem và UpdateItem liên tiếp, có retry.
- B. `TransactWriteItems` gồm Put có `ConditionExpression attribute_not_exists` và Update tăng bộ đếm.
- C. `BatchWriteItem` với hai thao tác.
- D. Dùng Streams để Lambda tăng bộ đếm sau mỗi lần ghi.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Trong transaction, điều kiện của Put không thoả thì cả transaction bị huỷ, kể cả thao tác Update (mục 4.2: chạy lại, `open_count` vẫn là 1). A có thể lệch khi lệnh thứ hai lỗi, hoặc tăng hai lần khi retry. C: `BatchWriteItem` không phải transaction, không hỗ trợ điều kiện, và chỉ có Put và Delete. D chạy được nhưng bộ đếm bị trễ và phải tự xử lý việc Lambda chạy lại.
</details>

Bài tiếp theo chuyển sang cấu hình và bí mật: **Parameter Store** và **Secrets Manager**, nơi cất tên bảng, URL và mật khẩu database thay cho biến môi trường trong user data, và cách để AWS tự xoay mật khẩu RDS mà app không bị gián đoạn.
