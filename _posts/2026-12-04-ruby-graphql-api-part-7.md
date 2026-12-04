---
layout: post
title:  "266. Making api with GraphQL (Bảo vệ API)."
date:   2026-12-04 14:03:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails]
image: assets/images/post_266/graphql-protect.png
series: ruby-graphql-api
---
Điểm mạnh nhất của GraphQL là client muốn lấy gì thì lấy. Đó cũng là điểm yếu nhất: client có thể gửi một câu query lồng rất sâu, hoặc lặp lại một field hàng trăm lần, và server sẽ cố gắng chạy hết. Với REST, mỗi endpoint làm bao nhiêu việc là do backend quyết định. Với GraphQL thì không, nên chúng ta phải tự đặt giới hạn.

#### Query lồng sâu
Trong schema của chúng ta, <mark>User</mark> có <mark>posts</mark>, <mark>Post</mark> lại có <mark>author</mark> là <mark>User</mark>. Vậy là có một vòng lặp, client có thể viết:
```graphql
{
  users {
    nodes {
      posts {
        author {
          posts {
            author {
              posts {
                author {
                  # ... lặp mãi
                }
              }
            }
          }
        }
      }
    }
  }
}
```
Mỗi tầng nhân số record lên, chỉ vài tầng là đủ làm server quá tải.

Generator ở bài 1 đã thêm sẵn <mark>max_depth(15)</mark>. Dự án nhỏ thì 10 là đủ:
```ruby
# app/graphql/graphql_sample_schema.rb

class GraphqlSampleSchema < GraphQL::Schema
  max_depth(10)
  # ...
end
```
Query quá sâu sẽ bị từ chối ngay từ bước kiểm tra, chưa chạy resolver nào:
```json
{
  "errors": [
    { "message": "Query has depth of 12, which exceeds max depth of 10" }
  ]
}
```
Cẩn thận: câu **introspection** mà Postman, GraphiQL dùng để đọc schema lồng tới 13 tầng, nên cũng bị chặn luôn, Postman sẽ không gợi ý field được nữa. Thêm <mark>count_introspection_fields: false</mark> để không tính các field introspection vào độ sâu:
```ruby
max_depth(10, count_introspection_fields: false)
```

#### Query quá rộng
Giới hạn độ sâu chưa đủ. Với **alias**, client có thể gọi cùng một field nhiều lần trong một query, không cần lồng sâu:
```graphql
{
  a1: users(first: 50) { nodes { posts { title } } }
  a2: users(first: 50) { nodes { posts { title } } }
  a3: users(first: 50) { nodes { posts { title } } }
  # ... a100
}
```
Câu này chỉ sâu 4 tầng, nhưng chạy 100 lần query <mark>users</mark>.

Để chặn trường hợp này thì dùng **complexity**: gem sẽ tính "chi phí" của câu query trước khi chạy. Mặc định mỗi field tính 1 điểm. Với connection (bài 4), chi phí các field bên trong được nhân với số record mỗi trang (<mark>first</mark>, hoặc <mark>default_max_page_size</mark> nếu client không truyền). Ví dụ:
- <mark>users(first: 10) { nodes { name posts { title } } }</mark>: 32 điểm.
- <mark>users(first: 50) { nodes { posts { title } } }</mark>: 102 điểm.

```ruby
# app/graphql/graphql_sample_schema.rb

max_complexity(300)
```
Câu query 5 alias ở trên đã tốn 510 điểm và bị chặn:
```json
{
  "errors": [
    { "message": "Query has complexity of 510, which exceeds max complexity of 300" }
  ]
}
```
Field nào nặng hơn bình thường (gọi API bên ngoài, full-text search...) thì tự đặt điểm cho nó:
```ruby
field :search, [Types::PostType], complexity: 10
```

Con số 300 không có công thức chung. Cách tôi hay làm: lấy những câu query nặng nhất mà FE thật sự dùng, đo complexity của chúng, rồi đặt giới hạn cao hơn một chút. Đo bằng:
```ruby
query = GraphQL::Query.new(GraphqlSampleSchema, "{ users(first: 10) { nodes { name posts { title } } } }")
GraphQL::Analysis.analyze_query(query, [GraphQL::Analysis::QueryComplexity]).first
# => 32
```

#### Câu query quá dài
Cũng do generator thêm sẵn, giới hạn số token (từ khóa, tên field, dấu ngoặc...) của câu query. Chặn trường hợp client gửi lên một chuỗi query vài MB, server tốn công parse dù cuối cùng có bị từ chối.
```ruby
max_query_string_tokens(5000)
```
Tương tự, <mark>validate_max_errors(100)</mark> dừng việc kiểm tra khi đã gặp 100 lỗi, không cố liệt kê hết lỗi của một câu query rác.

#### Timeout
Kể cả câu query hợp lệ cũng có thể chạy lâu (database chậm, dữ liệu lớn). Plugin <mark>Timeout</mark> sẽ dừng việc chạy các field tiếp theo khi quá thời gian:
```ruby
# app/graphql/graphql_sample_schema.rb

use GraphQL::Schema::Timeout, max_seconds: 5
```
Những field đã chạy xong vẫn được trả về, những field sau đó thành <mark>null</mark> kèm lỗi:
```json
{
  "errors": [
    { "message": "Timeout on Query.afterSlow", "path": ["afterSlow"] }
  ],
  "data": { "slow": "done", "afterSlow": null }
}
```
Lưu ý: timeout chỉ được kiểm tra **giữa** các field. Một field đang chạy một câu SQL 30 giây thì vẫn chạy hết 30 giây. Với database thì nên đặt thêm <mark>statement_timeout</mark> (Postgres) ở <mark>config/database.yml</mark>.

#### Tắt introspection ở production
**Introspection** là tính năng cho phép client hỏi server: "schema của anh có những type, field gì?". Postman, GraphiQL dùng nó để gợi ý field. Rất tiện khi phát triển, nhưng ở production thì nó cũng cho người lạ biết toàn bộ API của bạn, kể cả những field nội bộ.

Nếu API chỉ phục vụ FE/app của chính mình, có thể tắt ở production:
```ruby
# app/graphql/graphql_sample_schema.rb

disable_introspection_entry_points if Rails.env.production?
```
```json
{
  "errors": [
    { "message": "Field '__schema' doesn't exist on type 'Query'" }
  ]
}
```
FE vẫn cần schema để sinh code hoặc kiểm tra type, thì dump schema ra file rồi gửi cho họ (bài 10 sẽ nói).

Tắt introspection không làm API an toàn hơn về bản chất, nó chỉ làm kẻ xấu khó dò hơn. Kiểm tra quyền ở bài trước mới là thứ bảo vệ dữ liệu.

#### Rate limit
Các giới hạn ở trên áp dụng cho **từng** câu query. Còn một client gửi 10.000 câu query nhẹ mỗi phút thì phải giới hạn số request. Rails 8 có sẵn <mark>rate_limit</mark> cho controller:
```ruby
# app/controllers/graphql_controller.rb

class GraphqlController < ApplicationController
  rate_limit to: 100, within: 1.minute
  # ...
end
```
Request thứ 101 trong vòng 1 phút sẽ nhận về <mark>429 Too Many Requests</mark>. Mặc định nó đếm theo IP và lưu trong <mark>Rails.cache</mark>, nên cache store phải dùng chung giữa các server (<mark>solid_cache</mark>, Redis...). Muốn đếm theo user thì truyền thêm <mark>by: -> { current_user&.id || request.remote_ip }</mark>.

#### Tóm lại
Schema sau bài này:
```ruby
# app/graphql/graphql_sample_schema.rb

class GraphqlSampleSchema < GraphQL::Schema
  mutation(Types::MutationType)
  query(Types::QueryType)
  subscription(Types::SubscriptionType)

  use GraphQL::Dataloader
  use GraphQL::Subscriptions::ActionCableSubscriptions
  use GraphQL::Schema::Timeout, max_seconds: 5

  default_max_page_size 50
  max_depth(10, count_introspection_fields: false)
  max_complexity(300)
  max_query_string_tokens(5000)
  validate_max_errors(100)

  disable_introspection_entry_points if Rails.env.production?

  # ...
end
```

| Vấn đề | Cách chặn |
|---|---|
| Query lồng sâu | <mark>max_depth</mark> |
| Alias lặp lại, lấy quá nhiều record | <mark>max_complexity</mark>, <mark>default_max_page_size</mark> |
| Chuỗi query quá dài | <mark>max_query_string_tokens</mark> |
| Query chạy quá lâu | <mark>GraphQL::Schema::Timeout</mark>, <mark>statement_timeout</mark> |
| Dò schema | <mark>disable_introspection_entry_points</mark> |
| Gửi quá nhiều request | <mark>rate_limit</mark> |

Bài tiếp theo sẽ viết test cho tất cả những gì đã làm.
