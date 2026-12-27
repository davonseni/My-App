-- Development schema. Review service access and identity integration before applying.
-- This file is not applied by the app or its tests.
create table public.my_day_sync (
  user_id uuid primary key,
  revision bigint not null check (revision > 0),
  devices text[] not null,
  planner jsonb not null,
  constraint my_day_two_devices check (
    cardinality(devices) = 0 or (array_ndims(devices) = 1 and array_lower(devices,1) = 1 and cardinality(devices) between 1 and 2
    and devices[1] is not null and length(devices[1]) > 0
    and (cardinality(devices) = 1 or
      (devices[2] is not null and length(devices[2]) > 0 and devices[1] <> devices[2])))
  )
);
