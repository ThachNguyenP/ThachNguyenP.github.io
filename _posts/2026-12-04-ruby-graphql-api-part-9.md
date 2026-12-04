---
layout: post
title:  "268. Making api with GraphQL (Enum, Interface, Union, Input & Scalar)."
date:   2026-12-04 14:05:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails]
image: assets/images/post_268/graphql-types.png
series: ruby-graphql-api
---
Ở bài 2 chúng ta mới dùng **Object type** (<mark>UserType</mark>, <mark>PostType</mark>) và các type có sẵn như <mark>String</mark>, <mark>ID</mark>. GraphQL còn 5 loại type nữa, generator ở bài 1 đã tạo sẵn base class cho tất cả (<mark>BaseEnum</mark>, <mark>BaseInterface</mark>...) nhưng chúng ta chưa dùng tới. Bài này đi qua từng loại, kèm thêm mutation xóa post mà bài 3 còn thiếu.

#### Enum
Dùng khi một field chỉ nhận một số giá trị cố định. Ví dụ thêm trạng thái cho post: nháp hoặc đã đăng.
```sh
rails g migration AddStatusToPosts status:integer
```
```ruby
# db/migrate/xxx_add_status_to_posts.rb

add_column :posts, :status, :integer, null: false, default: 0
```
```ruby
# app/models/post.rb

class Post < ApplicationRecord
  belongs_to :user
  enum :status, { draft: 0, published: 1 }
  validates :title, presence: true
end
```
Enum phía GraphQL:
```ruby
# app/graphql/types/post_status_enum.rb

module Types
  class PostStatusEnum < Types::BaseEnum
    graphql_name "PostStatus"

    value "DRAFT", "Bản nháp, chỉ tác giả thấy", value: "draft"
    value "PUBLISHED", "Đã đăng", value: "published"
  end
end
```
- Tên giá trị phía GraphQL theo quy ước là chữ in hoa: <mark>DRAFT</mark>, <mark>PUBLISHED</mark>.
- <mark>value: "draft"</mark>: giá trị tương ứng phía Ruby. Client gửi <mark>DRAFT</mark> thì resolver nhận <mark>"draft"</mark>, và ngược lại, đúng với giá trị của Rails enum.
- <mark>graphql_name</mark>: mặc định gem chỉ bỏ hậu tố <mark>Type</mark> trong tên class, nên tên sẽ là <mark>PostStatusEnum</mark>. Tôi đặt lại cho gọn.

Thêm field vào <mark>PostType</mark>:
```ruby
# app/graphql/types/post_type.rb

field :status, Types::PostStatusEnum, null: false
```
Lợi ích so với dùng <mark>String</mark>: client gửi sai giá trị sẽ bị từ chối ngay từ bước kiểm tra, resolver không cần tự kiểm tra; FE nhìn schema là biết có những giá trị nào.
```json
{
  "errors": [
    {
      "message": "Argument 'status' on InputObject 'PostFilter' has an invalid value (DELETED). Expected type 'PostStatus'."
    }
  ]
}
```

#### Input Object
Argument bình thường chỉ nhận một giá trị đơn. Khi cần gửi lên một nhóm giá trị, ví dụ bộ lọc gồm nhiều điều kiện, thì gom chúng vào một **Input Object**:
```ruby
# app/graphql/types/post_filter_input.rb

module Types
  class PostFilterInput < Types::BaseInputObject
    graphql_name "PostFilter"

    argument :status, Types::PostStatusEnum, required: false
    argument :author_id, ID, required: false
    argument :title_contains, String, required: false
  end
end
```
Dùng làm argument cho query <mark>posts</mark> mới:
```ruby
# app/graphql/types/query_type.rb

field :posts, Types::PostType.connection_type, null: false do
  argument :filter, Types::PostFilterInput, required: false
end

def posts(filter: nil)
  scope = Post.order(:id)
  return scope unless filter

  scope = scope.where(status: filter.status) if filter.status
  scope = scope.where(user_id: filter.author_id) if filter.author_id
  scope = scope.where("title LIKE ?", "%#{Post.sanitize_sql_like(filter.title_contains)}%") if filter.title_contains
  scope
end
```
Bên trong resolver, <mark>filter</mark> là một object, lấy từng giá trị bằng <mark>filter.status</mark>, hoặc <mark>filter.to_h</mark> nếu muốn có hash.
```graphql
query($filter: PostFilter) {
  posts(filter: $filter) {
    nodes { id title status author { name } }
  }
}
```
```json
{ "filter": { "status": "PUBLISHED" } }
```
```json
{
  "data": {
    "posts": {
      "nodes": [
        { "id": "1", "title": "Hello GraphQL", "status": "PUBLISHED", "author": { "name": "Nolan" } },
        { "id": "2", "title": "Ballon d'Or", "status": "PUBLISHED", "author": { "name": "Messi" } }
      ]
    }
  }
}
```
Thật ra chúng ta đã dùng Input Object từ bài 3 mà không để ý: <mark>createUser(input: { ... })</mark>. <mark>RelayClassicMutation</mark> tự sinh ra một Input Object tên <mark>CreateUserInput</mark> từ các argument của mutation.

#### Interface
Interface là một tập field chung mà nhiều type cùng có. Ví dụ cả <mark>User</mark> và <mark>Post</mark> đều có <mark>id</mark> và <mark>createdAt</mark>:
```ruby
# app/graphql/types/record_interface.rb

module Types
  module RecordInterface
    include Types::BaseInterface

    graphql_name "Record"
    description "Những field chung của mọi record"

    field :id, ID, null: false
    field :created_at, GraphQL::Types::ISO8601DateTime, null: false
  end
end
```
Để ý interface là <mark>module</mark>, không phải <mark>class</mark>. Type nào có những field này thì khai báo <mark>implements</mark>, và bỏ các field đã có trong interface đi:
```ruby
# app/graphql/types/post_type.rb

module Types
  class PostType < Types::BaseObject
    implements Types::RecordInterface

    field :title, String, null: false
    field :body, String
    field :status, Types::PostStatusEnum, null: false
    field :author, Types::UserType, null: false
    # ...
  end
end
```
```ruby
# app/graphql/types/user_type.rb

module Types
  class UserType < Types::BaseObject
    implements Types::RecordInterface

    field :name, String, null: false
    # ...
  end
end
```
Giờ có thể viết một field trả về danh sách lẫn lộn user và post:
```ruby
# app/graphql/types/query_type.rb

field :records, [Types::RecordInterface], null: false, description: "5 user và 5 post mới nhất"

def records
  (User.order(created_at: :desc).limit(5) + Post.order(created_at: :desc).limit(5)).sort_by(&:created_at).reverse
end
```
Khi trả về một interface, gem cần biết mỗi object cụ thể là type nào. Đó là việc của <mark>resolve_type</mark> trong schema, generator đã để sẵn method này với <mark>TODO</mark>:
```ruby
# app/graphql/graphql_sample_schema.rb

def self.resolve_type(abstract_type, obj, ctx)
  case obj
  when User then Types::UserType
  when Post then Types::PostType
  else raise "Không biết type của #{obj.class}"
  end
end
```
Phía client, field chung thì lấy thẳng, field riêng của từng type thì dùng **inline fragment** <mark>... on Type</mark>. <mark>__typename</mark> là field có sẵn ở mọi type, cho biết object đó là type gì.
```graphql
{
  records {
    __typename
    id
    createdAt
    ... on User { name }
    ... on Post { title }
  }
}
```
```json
{
  "data": {
    "records": [
      { "__typename": "Post", "id": "3", "createdAt": "2026-12-04T07:33:38Z", "title": "Logged in" },
      { "__typename": "User", "id": "3", "createdAt": "2026-12-04T07:33:31Z", "name": "Ronaldo" }
    ]
  }
}
```

#### Union
Union cũng là "một trong nhiều type", nhưng các type đó **không cần có field chung**. Ví dụ ô tìm kiếm, kết quả có thể là user hoặc post:
```ruby
# app/graphql/types/search_result_union.rb

module Types
  class SearchResultUnion < Types::BaseUnion
    graphql_name "SearchResult"
    description "Kết quả tìm kiếm: có thể là user hoặc post"

    possible_types Types::UserType, Types::PostType
  end
end
```
```ruby
# app/graphql/types/query_type.rb

field :search, [Types::SearchResultUnion], null: false do
  argument :term, String
end

def search(term:)
  pattern = "%#{User.sanitize_sql_like(term)}%"
  User.where("name LIKE ?", pattern).limit(10) + Post.where("title LIKE ?", pattern).limit(10)
end
```
Union cũng dùng <mark>resolve_type</mark> ở trên. Khác với interface, union không có field chung nào, nên **mọi field** đều phải nằm trong fragment:
```graphql
{
  search(term: "e") {
    __typename
    ... on User { name }
    ... on Post { title author { name } }
  }
}
```
```json
{
  "data": {
    "search": [
      { "__typename": "User", "name": "Messi" },
      { "__typename": "Post", "title": "Hello GraphQL", "author": { "name": "Nolan" } }
    ]
  }
}
```
Lấy thẳng <mark>{ search(term: "e") { id } }</mark> sẽ bị lỗi <mark>Selections can't be made directly on unions</mark>.

Nên dùng cái nào?
- Các type có field chung và client hay lấy những field đó: **Interface**.
- Các type không liên quan gì nhau, chỉ tình cờ xuất hiện cùng một chỗ: **Union**.

#### Scalar
Scalar là giá trị đơn: <mark>String</mark>, <mark>Int</mark>, <mark>ID</mark>... Chúng ta có thể tự tạo scalar riêng, ví dụ <mark>Email</mark>, để kiểm tra định dạng ngay khi nhận vào:
```ruby
# app/graphql/types/email_scalar.rb

module Types
  class EmailScalar < Types::BaseScalar
    graphql_name "Email"
    description "Địa chỉ email, ví dụ: nolan@example.com"

    # client gửi lên -> Ruby
    def self.coerce_input(value, _context)
      if value.is_a?(String) && value.match?(URI::MailTo::EMAIL_REGEXP)
        value.downcase
      else
        raise GraphQL::CoercionError, "#{value.inspect} không phải là email hợp lệ"
      end
    end

    # Ruby -> trả về cho client
    def self.coerce_result(value, _context)
      value.to_s
    end
  end
end
```
- <mark>coerce_input</mark>: chạy với giá trị client gửi lên. Ở đây kiểm tra định dạng và đổi sang chữ thường.
- <mark>coerce_result</mark>: chạy với giá trị trả về cho client.

Dùng ở mutation <mark>createUser</mark> và field <mark>email</mark>:
```ruby
# app/graphql/mutations/create_user.rb
argument :email, Types::EmailScalar

# app/graphql/types/user_type.rb
field :email, Types::EmailScalar
```
Phía client vẫn gửi một chuỗi như cũ. Sai định dạng thì lỗi ngay, mutation chưa chạy:
```json
{
  "errors": [
    {
      "message": "\"not-an-email\" không phải là email hợp lệ",
      "path": ["mutation", "createUser", "input", "email"]
    }
  ]
}
```
Đúng định dạng thì <mark>KAKA@Example.com</mark> được lưu thành <mark>kaka@example.com</mark>.

Gem có sẵn một số scalar hay dùng: <mark>GraphQL::Types::ISO8601DateTime</mark>, <mark>ISO8601Date</mark>, <mark>JSON</mark>, <mark>BigInt</mark>. Lưu ý: kiểm tra ở scalar không thay cho validate ở model, vì dữ liệu còn có thể được tạo từ chỗ khác ngoài GraphQL.

#### Mutation xóa
Bài 3 mới có tạo và sửa. Mutation xóa post, cũng chỉ chủ post mới được xóa (giống <mark>UpdatePost</mark> ở bài 6):
```ruby
# app/graphql/mutations/delete_post.rb

module Mutations
  class DeletePost < AuthenticatedMutation
    argument :id, ID

    field :deleted_id, ID

    def authorized?(id:)
      @post = Post.find(id)

      unless @post.user_id == current_user.id
        raise GraphQL::ExecutionError.new("Bạn không có quyền xóa post này", extensions: { code: "FORBIDDEN" })
      end

      super
    end

    def resolve(id:)
      @post.destroy!
      { deleted_id: id }
    end
  end
end
```
```ruby
# app/graphql/types/mutation_type.rb

field :delete_post, mutation: Mutations::DeletePost
```
Record đã xóa thì không trả về được nữa, nên tôi trả về <mark>deletedId</mark>. FE dùng id này để bỏ post khỏi danh sách đang hiển thị (Apollo Client có thể tự xóa khỏi cache).
```graphql
mutation {
  deletePost(input: { id: 3 }) {
    deletedId
  }
}
```
```json
{ "data": { "deletePost": { "deletedId": "3" } } }
```

#### Tóm lại

| Type | Dùng khi | Ví dụ |
|---|---|---|
| Object | Một đối tượng có nhiều field | <mark>User</mark>, <mark>Post</mark> |
| Enum | Giá trị chỉ nằm trong một danh sách cố định | <mark>PostStatus</mark> |
| Input Object | Gửi lên một nhóm giá trị | <mark>PostFilter</mark> |
| Interface | Nhiều type có chung một số field | <mark>Record</mark> |
| Union | Một trong nhiều type không liên quan | <mark>SearchResult</mark> |
| Scalar | Một giá trị đơn có định dạng riêng | <mark>Email</mark> |

Bài cuối của series sẽ nói về phía client: fragment, alias, directive, và cách thay đổi schema mà không làm hỏng FE.
