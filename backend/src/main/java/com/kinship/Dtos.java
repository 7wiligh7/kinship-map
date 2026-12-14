package com.kinship;

import java.util.List;
import java.util.Map;

import com.fasterxml.jackson.annotation.JsonProperty;

/** API 请求体 / 响应里用到的简单数据结构。 */
public final class Dtos {

    private Dtos() {}

    public record RegisterIn(String username, String password) {}

    public record LoginIn(String username, String password) {}

    public record ShareCodeIn(
            @JsonProperty("can_edit") boolean canEdit,
            @JsonProperty("expires_hours") Integer expiresHours) {}

    public record RedeemIn(String code) {}

    public record ArchiveMetaIn(String name, String emoji) {}

    public record ArchiveIn(
            int version,
            String activeRegionId,
            boolean regionsCleared,
            int titlesSplit,
            List<Map<String, Object>> regions,
            List<Map<String, Object>> places,
            List<Map<String, Object>> persons,
            List<Map<String, Object>> relations) {

        public ArchiveIn {
            if (regions == null) regions = List.of();
            if (places == null) places = List.of();
            if (persons == null) persons = List.of();
            if (relations == null) relations = List.of();
        }
    }
}