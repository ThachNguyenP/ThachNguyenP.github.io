---
layout: post
title:  "264. Making api with GraphQL (Subscription)."
date:   2026-12-04 14:01:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails]
image: assets/images/post_264/graphql-subscription.png
series: ruby-graphql-api
---
Bài 1 có nhắc tới loại operation thứ 3 của GraphQL: <mark>Subscription</mark>, dùng cho dữ liệu **realtime**. Client đăng ký một lần, sau đó mỗi khi có sự kiện thì server tự đẩy dữ liệu về, không cần client hỏi lại.

Ví dụ trong bài này: client theo dõi một user, mỗi khi user đó đăng post mới thì client nhận được ngay.

#### Cách hoạt động
- Query và mutation đi qua HTTP <mark>POST /graphql</mark>, hỏi một lần, trả lời một lần.
- Subscription cần một kết nối luôn mở, nên phải đi qua **WebSocket**. Trên Rails thì đó là <mark>ActionCable</mark>.
- Server không tự biết lúc nào có post mới. Chúng ta phải chủ động gọi <mark>trigger</mark> ở chỗ tạo post, gem sẽ tìm các client đang đăng ký và gửi dữ liệu cho họ.

#### Version sử dụng
- Ruby 3.4
- Rails 8.1
- gem <mark>graphql</mark> 2.6
- Redis 7, chạy bằng Docker ([OrbStack]({{ site.baseurl }}/orbstack-docker/))

#### Redis
ActionCable cần một nơi để các process nói chuyện với nhau. Mặc định ở môi trường development, Rails dùng adapter <mark>async</mark>, nó chỉ chạy trong cùng một process. Nghĩa là nếu trigger từ <mark>rails console</mark>, từ Sidekiq job hay từ một server khác thì client sẽ không nhận được gì. Vì vậy tôi dùng Redis luôn cho giống production.

Chạy Redis bằng Docker:
```sh
docker run -d --name redis -p 6379:6379 redis:7-alpine
docker exec redis redis-cli ping
# PONG
```
Thêm gem <mark>redis</mark> và sửa <mark>config/cable.yml</mark>
```sh
bundle add redis
```
```yaml
# config/cable.yml

development:
  adapter: redis
  url: redis://localhost:6379/1
```

Ngoài ra, ActionCable mặc định kiểm tra header <mark>Origin</mark> của request websocket. Để test bằng script hoặc Postman ở local, tôi tắt việc kiểm tra này ở development (production thì nên cấu hình <mark>allowed_request_origins</mark> cho đúng domain của FE).
```ruby
# config/environments/development.rb

config.action_cable.disable_request_forgery_protection = true
```

#### Channel
Project <mark>--api</mark> chưa có thư mục <mark>app/channels</mark>, tạo 2 class base của ActionCable:
```ruby
# app/channels/application_cable/connection.rb

module ApplicationCable
  class Connection < ActionCable::Connection::Base
  end
end
```
```ruby
# app/channels/application_cable/channel.rb

module ApplicationCable
  class Channel < ActionCable::Channel::Base
  end
end
```
Và một channel để nhận câu query GraphQL qua websocket. Có thể hiểu nó đóng vai trò giống <mark>GraphqlController</mark>, chỉ khác là đi qua websocket.
```ruby
# app/channels/graphql_channel.rb

class GraphqlChannel < ApplicationCable::Channel
  def subscribed
    @subscription_ids = []
  end

  def execute(data)
    result = GraphqlSampleSchema.execute(
      data["query"],
      variables: data["variables"] || {},
      operation_name: data["operationName"],
      context: { channel: self }
    )

    # lưu lại id để xóa subscription khi client ngắt kết nối
    if result.context[:subscription_id]
      @subscription_ids << result.context[:subscription_id]
    end

    transmit({ result: result.to_h, more: result.subscription? })
  end

  def unsubscribed
    @subscription_ids.each do |sid|
      GraphqlSampleSchema.subscriptions.delete_subscription(sid)
    end
  end
end
```
- <mark>context: { channel: self }</mark>: bắt buộc, gem dùng channel này để biết gửi dữ liệu về cho ai.
- <mark>unsubscribed</mark>: client đóng tab, mất mạng... thì xóa subscription đi, tránh gửi dữ liệu vào chỗ không còn ai nghe.

#### Schema
Khai báo root <mark>subscription</mark> và bật plugin <mark>ActionCableSubscriptions</mark>
```ruby
# app/graphql/graphql_sample_schema.rb

class GraphqlSampleSchema < GraphQL::Schema
  mutation(Types::MutationType)
  query(Types::QueryType)
  subscription(Types::SubscriptionType)

  use GraphQL::Subscriptions::ActionCableSubscriptions
  # ...
end
```

#### Subscription
Giống mutation, mỗi subscription là một class. Tạo một base class trước:
```ruby
# app/graphql/subscriptions/base_subscription.rb

module Subscriptions
  class BaseSubscription < GraphQL::Schema::Subscription
    argument_class Types::BaseArgument
    field_class Types::BaseField
    object_class Types::BaseObject
  end
end
```
Rồi tới subscription <mark>postCreated</mark>, nhận vào <mark>userId</mark> của user cần theo dõi:
```ruby
# app/graphql/subscriptions/post_created.rb

module Subscriptions
  class PostCreated < BaseSubscription
    argument :user_id, ID

    field :post, Types::PostType, null: false

    # chạy 1 lần lúc client đăng ký
    def subscribe(user_id:)
      :no_response
    end

    # chạy mỗi lần có trigger, object là payload được trigger
    def update(user_id:)
      { post: object }
    end
  end
end
```
- <mark>subscribe</mark>: chạy lúc client vừa đăng ký. Trả về <mark>:no_response</mark> nghĩa là chưa có gì để gửi, chỉ đăng ký thôi. Đây cũng là chỗ để kiểm tra quyền, ví dụ user có được phép theo dõi hay không.
- <mark>update</mark>: chạy mỗi lần có trigger. <mark>object</mark> chính là thứ được truyền vào lúc trigger, ở đây là record <mark>Post</mark>.

Khai báo vào root <mark>SubscriptionType</mark>
```ruby
# app/graphql/types/subscription_type.rb

module Types
  class SubscriptionType < Types::BaseObject
    field :post_created, subscription: Subscriptions::PostCreated
  end
end
```

#### Trigger
Series chưa có mutation tạo post, viết luôn, rồi gọi <mark>trigger</mark> sau khi lưu thành công:
```ruby
# app/graphql/mutations/create_post.rb

module Mutations
  class CreatePost < BaseMutation
    argument :user_id, ID
    argument :title, String
    argument :body, String, required: false

    field :post, Types::PostType
    field :errors, [String], null: false

    def resolve(user_id:, **attributes)
      post = User.find(user_id).posts.new(attributes)

      if post.save
        GraphqlSampleSchema.subscriptions.trigger(:post_created, { user_id: post.user_id }, post)
        { post:, errors: [] }
      else
        { post: nil, errors: post.errors.full_messages }
      end
    end
  end
end
```
```ruby
# app/graphql/types/mutation_type.rb

field :create_post, mutation: Mutations::CreatePost
```
<mark>trigger</mark> nhận 3 tham số:
1. Tên subscription: <mark>:post_created</mark>.
2. Argument: <mark>{ user_id: 1 }</mark>. Chỉ những client đăng ký với **đúng argument này** mới nhận được. Client theo dõi user 2 sẽ không nhận post của user 1.
3. Payload: record <mark>post</mark>, sẽ thành <mark>object</mark> trong method <mark>update</mark>.

Trigger có thể gọi ở bất cứ đâu: model callback, service, background job... không nhất thiết phải trong mutation.

#### Test
Curl không dùng được với websocket, nên tôi viết một script Node nhỏ. Node bản mới có sẵn <mark>WebSocket</mark>, không cần cài thêm package.

ActionCable có protocol riêng: client phải <mark>subscribe</mark> vào channel trước, khi server xác nhận (<mark>confirm_subscription</mark>) thì mới gửi câu query GraphQL bằng action <mark>execute</mark>.
```js
// client/subscribe.mjs

const userId = process.argv[2] ?? "1";
const ws = new WebSocket("ws://localhost:3000/cable");
const identifier = JSON.stringify({ channel: "GraphqlChannel" });

const query = `
  subscription OnPostCreated($userId: ID!) {
    postCreated(userId: $userId) {
      post { id title author { name } }
    }
  }
`;

ws.onopen = () => {
  ws.send(JSON.stringify({ command: "subscribe", identifier }));
};

ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);

  // ActionCable xác nhận đã vào channel, giờ mới gửi câu subscription
  if (msg.type === "confirm_subscription") {
    ws.send(JSON.stringify({
      command: "message",
      identifier,
      data: JSON.stringify({ action: "execute", query, variables: { userId } }),
    }));
    console.log(`Đang chờ post mới của user ${userId}...`);
  }

  // dữ liệu từ GraphqlChannel (bỏ qua các message hệ thống như ping, welcome)
  if (!msg.type && msg.message) {
    console.log(JSON.stringify(msg.message, null, 2));
  }
};
```
Start server bằng <mark>rails s</mark>, rồi mở 2 terminal, một bên theo dõi user 1, một bên theo dõi user 2:
```sh
node client/subscribe.mjs 1
node client/subscribe.mjs 2
```
Ngay khi đăng ký, mỗi bên nhận được một message rỗng, do <mark>subscribe</mark> trả về <mark>:no_response</mark>. <mark>more: true</mark> nghĩa là kết nối vẫn mở, sẽ còn dữ liệu nữa.
```json
{
  "result": { "data": {} },
  "more": true
}
```
Giờ tạo một post cho user 1:
```sh
curl -X POST http://localhost:3000/graphql \
  -H "Content-Type: application/json" \
  -d '{"query": "mutation { createPost(input: { userId: 1, title: \"Subscription is cool\" }) { post { id } errors } }"}'
```
Terminal theo dõi user 1 nhận được ngay:
```json
{
  "result": {
    "data": {
      "postCreated": {
        "post": {
          "id": "3",
          "title": "Subscription is cool",
          "author": { "name": "Nolan" }
        }
      }
    }
  },
  "more": true
}
```
Còn terminal theo dõi user 2 thì không có gì, đúng như mong đợi.

Thử trigger từ một process khác, ví dụ <mark>rails runner</mark>. Nhờ có Redis nên client vẫn nhận được, với adapter <mark>async</mark> thì sẽ không.
```sh
rails runner 'post = User.find(1).posts.create!(title: "From console"); GraphqlSampleSchema.subscriptions.trigger(:post_created, { user_id: 1 }, post)'
```

#### Phía FE
Thực tế FE sẽ không tự viết protocol như script trên. Gem có package <mark>graphql-ruby-client</mark> trên npm, có sẵn adapter cho Apollo Client, Relay và urql, chỉ cần truyền vào consumer của <mark>@rails/actioncable</mark>.
```js
import { createConsumer } from "@rails/actioncable";
import ActionCableLink from "graphql-ruby-client/subscriptions/ActionCableLink";

const cable = createConsumer("ws://localhost:3000/cable");
const link = new ActionCableLink({ cable });
// dùng link này cho các operation subscription của Apollo Client
```

#### Lưu ý
- Mỗi subscription đang mở là một kết nối websocket và tốn tài nguyên trên server. Chỉ nên dùng cho những gì thật sự cần realtime: chat, thông báo, trạng thái đơn hàng... Còn lại thì query bình thường, hoặc cho client tự gọi lại sau vài giây (polling) là đủ.
- Payload trigger nên nhỏ gọn. Mỗi client sẽ chạy lại câu query của họ trên payload đó, nên 1.000 client là 1.000 lần chạy <mark>update</mark>.
- Production: Rails 8 mặc định dùng <mark>solid_cable</mark> (lưu trong database) thay vì Redis, cũng chạy được với nhiều process. Dùng cái nào cũng được.

Bài tiếp theo sẽ là authentication và phân quyền.
